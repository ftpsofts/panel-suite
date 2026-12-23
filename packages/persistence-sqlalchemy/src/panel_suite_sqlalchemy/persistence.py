from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
from typing import Any, Iterator

from sqlalchemy import Engine, create_engine, text
from sqlalchemy.orm import Session, sessionmaker

from panel_suite_core import (
    IdempotencyLookup,
    PanelInstance,
    PersistenceCapabilities,
    ProtocolException,
    QueryBuilderValidator,
    RequestContext,
    TablePage,
    TableQuery,
    TenantContext,
    random_hex,
)

from .models import (
    Attachment,
    Base,
    Customer,
    Membership,
    Notification,
    Order,
    OrderItem,
    Product,
    ProductTag,
    PsIdempotencyLedger,
    PsOutbox,
    PsPanelInstance,
    Tag,
    Tenant,
    User,
    Variant,
)

TABLE_MAP: dict[str, str] = {
    "customers": "customers",
    "orders": "orders",
    "products": "products",
    "tags": "tags",
    "product_tags": "product_tags",
    "order_items": "order_items",
    "variants": "variants",
    "attachments": "attachments",
    "notifications": "notifications",
}

SOFT_DELETE_TABLES = frozenset({"customers", "orders"})
VERSIONED_TABLES = frozenset({"customers", "orders", "products"})
CREATED_AT_TABLES = frozenset({"customers", "orders", "products", "attachments", "notifications"})
FLOAT_COLS = frozenset({"credit_limit", "unit_price", "total_amount"})
INT_COLS = frozenset({"sort_order", "version", "quantity", "byte_size", "fencing_token"})
BOOL_COLS = frozenset({"is_active", "app_mfa_enabled"})

_ACTIVE_SESSION: ContextVar[Session | None] = ContextVar("ps_sa_active_session", default=None)


def _assert_safe_ident(ident: str) -> str:
    if not re.match(r"^[a-zA-Z_][a-zA-Z0-9_.]*$", ident):
        raise ProtocolException("INVALID_PAYLOAD", f"Unsafe SQL identifier rejected: {ident}")
    return ident


def _escape_like(val: str) -> str:
    return val.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _norm_col_val(col: str, val: Any) -> Any:
    if val is None:
        return None
    if col in FLOAT_COLS:
        return float(val)
    if col in INT_COLS:
        return int(val)
    if col in BOOL_COLS:
        return 1 if bool(val) else 0
    return val


def create_sqlite_session_factory(db_path: str | Path = ":memory:") -> tuple[Engine, sessionmaker[Session]]:
    url = "sqlite:///:memory:" if str(db_path) == ":memory:" else f"sqlite:///{Path(db_path)}"
    connect_args = {"check_same_thread": False}
    engine = create_engine(url, connect_args=connect_args, future=True)
    factory = sessionmaker(bind=engine, expire_on_commit=False, future=True)
    return engine, factory


def migrate_and_seed_sqlalchemy(engine: Engine, seed_data: dict[str, Any]) -> None:
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False, future=True)
    with factory() as sess:
        if sess.query(Tenant).count() > 0:
            return
        model_map: list[tuple[str, type[Any]]] = [
            ("tenants", Tenant),
            ("users", User),
            ("memberships", Membership),
            ("customers", Customer),
            ("products", Product),
            ("tags", Tag),
            ("product_tags", ProductTag),
            ("orders", Order),
            ("order_items", OrderItem),
            ("variants", Variant),
            ("attachments", Attachment),
            ("notifications", Notification),
        ]
        for key, model_cls in model_map:
            for row in seed_data.get(key) or []:
                sess.add(model_cls(**row))
        sess.commit()


class SqlAlchemySessionMixin:
    def __init__(self, session_factory: sessionmaker[Session]) -> None:
        self._session_factory = session_factory

    @contextmanager
    def _session_scope(self, write: bool = False) -> Iterator[Session]:
        active = _ACTIVE_SESSION.get()
        if active is not None:
            yield active
            return
        with self._session_factory() as sess:
            if write:
                with sess.begin():
                    yield sess
            else:
                yield sess


class SqlAlchemyPersistenceAdapter(SqlAlchemySessionMixin):
    def capabilities(self) -> PersistenceCapabilities:
        return PersistenceCapabilities(
            adapter_name="panel-suite-sqlalchemy",
            adapter_version="0.1.0",
            profile="relational-full",
            operations={
                "joins": True,
                "nested_relation_predicates": True,
                "relation_sorting": True,
                "aggregates_and_counts": True,
                "relation_aggregates": True,
                "polymorphic_relations": True,
                "pivot_operations": True,
                "pivot_duplicate_keys": False,
                "soft_deletes": True,
                "offset_pagination": True,
                "cursor_pagination": True,
                "bulk_reorder": True,
                "case_insensitive_search": True,
            },
            transactions={
                "acid_transactions": True,
                "savepoints": True,
                "pessimistic_row_locking": False,
                "optimistic_version_check": True,
                "transactional_outbox_with_domain": True,
            },
        )

    def transaction(self, fn: Any) -> Any:
        existing = _ACTIVE_SESSION.get()
        if existing is not None:
            with existing.begin_nested():
                return fn()
        with self._session_factory() as sess:
            with sess.begin():
                token = _ACTIVE_SESSION.set(sess)
                try:
                    return fn()
                finally:
                    _ACTIVE_SESSION.reset(token)

    def health_check(self) -> bool:
        try:
            with self._session_scope() as sess:
                sess.execute(text("SELECT 1"))
            return True
        except Exception:
            return False

    def _table(self, resource: str) -> str:
        if resource not in TABLE_MAP:
            raise ProtocolException("NOT_FOUND", f"Unknown SQLAlchemy resource: {resource}")
        return TABLE_MAP[resource]

    def _build_where(
        self, ctx: RequestContext, resource: str, table: str, query: TableQuery
    ) -> tuple[str, str, str, dict[str, Any]]:
        select_extra = ""
        join_sql = ""
        jr = query.join_relation
        if isinstance(jr, dict) and jr.get("table") and jr.get("local_key") and jr.get("foreign_key"):
            jt = _assert_safe_ident(str(jr["table"]))
            lk = _assert_safe_ident(str(jr["local_key"]))
            fk = _assert_safe_ident(str(jr["foreign_key"]))
            join_sql = f"LEFT JOIN {jt} ON {jt}.{fk} = {table}.{lk} AND {jt}.tenant_id = {table}.tenant_id"
            cols = jr.get("columns") or {}
            if isinstance(cols, dict):
                extras = [
                    f"{jt}.{_assert_safe_ident(str(src))} AS {_assert_safe_ident(str(alias))}"
                    for src, alias in cols.items()
                ]
                if extras:
                    select_extra = ", " + ", ".join(extras)

        clauses: list[str] = []
        params: dict[str, Any] = {}
        p_idx = 0

        def bind(val: Any) -> str:
            nonlocal p_idx
            k = f"p_{p_idx}"
            p_idx += 1
            params[k] = val
            return f":{k}"

        if ctx.tenant is not None:
            clauses.append(f"{table}.tenant_id = {bind(ctx.tenant.id)}")
        if resource in SOFT_DELETE_TABLES:
            if query.trashed == "without":
                clauses.append(f"{table}.deleted_at IS NULL")
            elif query.trashed == "only":
                clauses.append(f"{table}.deleted_at IS NOT NULL")

        for col, val in query.extra_where_equals.items():
            clauses.append(f"{table}.{_assert_safe_ident(col)} = {bind(val)}")

        for col, fval in query.filters.items():
            if fval in (None, ""):
                continue
            sc = _assert_safe_ident(col)
            if isinstance(fval, bool):
                clauses.append(f"{table}.{sc} = {bind(1 if fval else 0)}")
            else:
                clauses.append(f"{table}.{sc} = {bind(fval)}")

        if query.search and query.searchable_columns:
            like_val = f"%{_escape_like(query.search.lower())}%"
            s_parts = [f"LOWER(CAST({table}.{_assert_safe_ident(c)} AS TEXT)) LIKE {bind(like_val)} ESCAPE '\\'" for c in query.searchable_columns]
            clauses.append(f"({' OR '.join(s_parts)})")

        if query.query_builder_ast is not None:
            QueryBuilderValidator.assert_valid(query.query_builder_ast, list(query.allowed_constraints), self.capabilities())

            def compile_ast(node: dict[str, Any]) -> str:
                if isinstance(node.get("rules"), list):
                    comb = "OR" if str(node.get("combinator", "and")).lower() == "or" else "AND"
                    parts = [compile_ast(ch) for ch in node["rules"] if isinstance(ch, dict)]
                    return f"({f' {comb} '.join(parts)})" if parts else "(1=1)"
                c = _assert_safe_ident(str(node.get("constraint") or ""))
                op = str(node.get("operator") or "equals")
                val = node.get("value")
                if op == "relation_count_gte" and c == "orders" and resource == "customers":
                    return f"(SELECT COUNT(*) FROM orders o_cnt WHERE o_cnt.customer_id = {table}.id AND o_cnt.tenant_id = {table}.tenant_id AND o_cnt.deleted_at IS NULL) >= {bind(int(val or 0))}"
                if op == "has" and "." in c:
                    rel_col, target_col = c.split(".", 1)
                    if rel_col == "tags" and resource == "products":
                        return f"EXISTS (SELECT 1 FROM product_tags pt INNER JOIN tags tg ON tg.id = pt.tag_id WHERE pt.product_id = {table}.id AND pt.tenant_id = {table}.tenant_id AND LOWER(tg.{_assert_safe_ident(target_col)}) = LOWER({bind(val)}))"
                col_expr = f"{table}.{c}"
                if op == "equals":
                    return f"{col_expr} = {bind(val)}"
                if op == "not_equals":
                    return f"{col_expr} != {bind(val)}"
                if op == "contains":
                    return f"LOWER(CAST({col_expr} AS TEXT)) LIKE {bind('%' + _escape_like(str(val or '').lower()) + '%')} ESCAPE '\\'"
                if op == "starts_with":
                    return f"LOWER(CAST({col_expr} AS TEXT)) LIKE {bind(_escape_like(str(val or '').lower()) + '%')} ESCAPE '\\'"
                if op == "ends_with":
                    return f"LOWER(CAST({col_expr} AS TEXT)) LIKE {bind('%' + _escape_like(str(val or '').lower()))} ESCAPE '\\'"
                if op == "gt":
                    return f"{col_expr} > {bind(val)}"
                if op == "gte":
                    return f"{col_expr} >= {bind(val)}"
                if op == "lt":
                    return f"{col_expr} < {bind(val)}"
                if op == "lte":
                    return f"{col_expr} <= {bind(val)}"
                if op == "is_true":
                    return f"{col_expr} = 1"
                if op == "is_false":
                    return f"{col_expr} = 0"
                if op == "in" and isinstance(val, list) and val:
                    b_list = ", ".join(bind(v) for v in val)
                    return f"{col_expr} IN ({b_list})"
                raise ProtocolException("INVALID_PAYLOAD", f"Unsupported QueryBuilder operator: {op}")

            clauses.append(compile_ast(query.query_builder_ast))

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        return select_extra, join_sql, where_sql, params

    def query_records(self, ctx: RequestContext, resource: str, query: TableQuery) -> TablePage:
        table = self._table(resource)
        select_extra, join_sql, where_sql, params = self._build_where(ctx, resource, table, query)
        sort_col = query.sort if query.sort in query.sortable_columns else "id"
        sort_map = (query.join_relation or {}).get("sort_map") if isinstance(query.join_relation, dict) else {}
        mapped_sort = _assert_safe_ident(str(sort_map[sort_col])) if isinstance(sort_map, dict) and sort_col in sort_map else f"{table}.{_assert_safe_ident(sort_col)}"
        direction = "DESC" if str(query.direction).lower() == "desc" else "ASC"
        per_page = max(1, min(100, int(query.per_page)))
        page = max(1, int(query.page))
        offset = (page - 1) * per_page

        with self._session_scope() as sess:
            total = int(sess.execute(text(f"SELECT COUNT(*) FROM {table} {join_sql} {where_sql}"), params).scalar_one() or 0)
            rows_res = sess.execute(
                text(f"SELECT {table}.*{select_extra} FROM {table} {join_sql} {where_sql} ORDER BY {mapped_sort} {direction} LIMIT :ps_lim OFFSET :ps_off"),
                {**params, "ps_lim": per_page, "ps_off": offset},
            )
            rows = [dict(r._mapping) for r in rows_res]

        return TablePage(rows=rows, total=total, page=page, per_page=per_page)

    def find_scoped_record(self, ctx: RequestContext, resource: str, record_id: str) -> dict[str, Any] | None:
        return self._find_by_scope(ctx, resource, record_id, False)

    def find_scoped_record_including_trashed(self, ctx: RequestContext, resource: str, record_id: str) -> dict[str, Any] | None:
        return self._find_by_scope(ctx, resource, record_id, True)

    def _find_by_scope(self, ctx: RequestContext, resource: str, record_id: str, with_trashed: bool) -> dict[str, Any] | None:
        table = self._table(resource)
        clauses = ["id = :rid"]
        params: dict[str, Any] = {"rid": record_id}
        if ctx.tenant is not None:
            clauses.append("tenant_id = :tid")
            params["tid"] = ctx.tenant.id
        if not with_trashed and resource in SOFT_DELETE_TABLES:
            clauses.append("deleted_at IS NULL")
        with self._session_scope() as sess:
            row = sess.execute(text(f"SELECT * FROM {table} WHERE {' AND '.join(clauses)} LIMIT 1"), params).first()
            return dict(row._mapping) if row else None

    def exists_scoped(self, ctx: RequestContext, resource: str, record_id: str) -> bool:
        return self._find_by_scope(ctx, resource, record_id, True) is not None

    def create_record(self, ctx: RequestContext, resource: str, data: dict[str, Any]) -> dict[str, Any]:
        table = self._table(resource)
        row = dict(data)
        row.setdefault("id", f"{resource[:3]}-sa-{random_hex(6)}")
        if ctx.tenant is not None:
            row.setdefault("tenant_id", ctx.tenant.id)
        if resource == "customers":
            row.setdefault("is_active", 1)
            row.setdefault("credit_limit", 0.0)
        if resource == "orders":
            row.setdefault("total_amount", 0.0)
        if resource in VERSIONED_TABLES:
            row.setdefault("version", 1)
        if resource in CREATED_AT_TABLES:
            row.setdefault("created_at", ctx.clock.now_utc().isoformat().replace("+00:00", "Z"))
        cols = [_assert_safe_ident(k) for k in row.keys()]
        vals = {c: _norm_col_val(c, row[c]) for c in cols}
        placeholders = ", ".join(f":{c}" for c in cols)
        with self._session_scope(write=True) as sess:
            sess.execute(text(f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({placeholders})"), vals)
        return self.find_scoped_record_including_trashed(ctx, resource, str(row["id"])) or row

    def update_record_optimistic(
        self, ctx: RequestContext, resource: str, record_id: str, expected_version: int, data: dict[str, Any]
    ) -> dict[str, Any] | None:
        table = self._table(resource)
        clean = {_assert_safe_ident(k): _norm_col_val(k, v) for k, v in data.items() if k not in ("id", "tenant_id", "version")}
        clean["version"] = expected_version + 1
        set_sql = ", ".join(f"{c} = :set_{c}" for c in clean.keys())
        params: dict[str, Any] = {f"set_{c}": v for c, v in clean.items()}
        clauses = ["id = :rid", "version = :exp_ver"]
        params["rid"] = record_id
        params["exp_ver"] = expected_version
        if ctx.tenant is not None:
            clauses.append("tenant_id = :tid")
            params["tid"] = ctx.tenant.id
        with self._session_scope(write=True) as sess:
            res = sess.execute(text(f"UPDATE {table} SET {set_sql} WHERE {' AND '.join(clauses)}"), params)
            if (res.rowcount or 0) != 1:
                return None
        return self.find_scoped_record_including_trashed(ctx, resource, record_id)

    def update_record_conditional(
        self, ctx: RequestContext, resource: str, record_id: str, expected_equals: dict[str, Any], data: dict[str, Any]
    ) -> dict[str, Any] | None:
        table = self._table(resource)
        clean = {_assert_safe_ident(k): _norm_col_val(k, v) for k, v in data.items() if k not in ("id", "tenant_id")}
        set_sql = ", ".join(f"{c} = :set_{c}" for c in clean.keys())
        params: dict[str, Any] = {f"set_{c}": v for c, v in clean.items()}
        clauses = ["id = :rid"]
        params["rid"] = record_id
        if ctx.tenant is not None:
            clauses.append("tenant_id = :tid")
            params["tid"] = ctx.tenant.id
        for idx, (ec, ev) in enumerate(expected_equals.items()):
            sc = _assert_safe_ident(ec)
            clauses.append(f"{sc} = :eq_{idx}")
            params[f"eq_{idx}"] = ev
        with self._session_scope(write=True) as sess:
            res = sess.execute(text(f"UPDATE {table} SET {set_sql} WHERE {' AND '.join(clauses)}"), params)
            if (res.rowcount or 0) != 1:
                return None
        return self.find_scoped_record_including_trashed(ctx, resource, record_id)

    def delete_record(self, ctx: RequestContext, resource: str, record_id: str) -> bool:
        table = self._table(resource)
        clauses = ["id = :rid"]
        params: dict[str, Any] = {"rid": record_id}
        if ctx.tenant is not None:
            clauses.append("tenant_id = :tid")
            params["tid"] = ctx.tenant.id
        with self._session_scope(write=True) as sess:
            res = sess.execute(text(f"DELETE FROM {table} WHERE {' AND '.join(clauses)}"), params)
            return (res.rowcount or 0) > 0

    def soft_delete_record(self, ctx: RequestContext, resource: str, record_id: str) -> bool:
        if resource not in SOFT_DELETE_TABLES:
            return self.delete_record(ctx, resource, record_id)
        table = self._table(resource)
        clauses = ["id = :rid", "deleted_at IS NULL"]
        params: dict[str, Any] = {"rid": record_id, "ts": ctx.clock.now_utc().isoformat().replace("+00:00", "Z")}
        if ctx.tenant is not None:
            clauses.append("tenant_id = :tid")
            params["tid"] = ctx.tenant.id
        with self._session_scope(write=True) as sess:
            res = sess.execute(text(f"UPDATE {table} SET deleted_at = :ts WHERE {' AND '.join(clauses)}"), params)
            return (res.rowcount or 0) > 0

    def restore_record(self, ctx: RequestContext, resource: str, record_id: str) -> bool:
        table = self._table(resource)
        clauses = ["id = :rid"]
        params: dict[str, Any] = {"rid": record_id}
        if ctx.tenant is not None:
            clauses.append("tenant_id = :tid")
            params["tid"] = ctx.tenant.id
        with self._session_scope(write=True) as sess:
            res = sess.execute(text(f"UPDATE {table} SET deleted_at = NULL WHERE {' AND '.join(clauses)}"), params)
            return (res.rowcount or 0) > 0

    def force_delete_record(self, ctx: RequestContext, resource: str, record_id: str) -> bool:
        return self.delete_record(ctx, resource, record_id)

    def replicate_record(
        self, ctx: RequestContext, resource: str, record_id: str, overrides: dict[str, Any] | None = None
    ) -> dict[str, Any] | None:
        rec = self.find_scoped_record(ctx, resource, record_id)
        if not rec:
            return None
        copy = dict(rec)
        for k in ("id", "created_at", "deleted_at", "version"):
            copy.pop(k, None)
        if resource == "customers" and "email" in copy:
            copy["email"] = f"copy-{random_hex(4)}-{copy['email']}"
        if overrides:
            copy.update(overrides)
        return self.create_record(ctx, resource, copy)

    def query_attached_pivot(
        self, ctx: RequestContext, pivot_table: str, parent_col: str, parent_id: str, related_col: str, related_res: str
    ) -> list[dict[str, Any]]:
        pt = _assert_safe_ident(pivot_table)
        pc = _assert_safe_ident(parent_col)
        rc = _assert_safe_ident(related_col)
        rt = self._table(related_res)
        params: dict[str, Any] = {"pid": parent_id}
        t_sql = ""
        if ctx.tenant is not None:
            t_sql = f"AND p.tenant_id = :tid AND r.tenant_id = :tid"
            params["tid"] = ctx.tenant.id
        with self._session_scope() as sess:
            rows = sess.execute(
                text(f"SELECT r.*, p.sort_order AS pivot_sort_order FROM {rt} r INNER JOIN {pt} p ON p.{rc} = r.id WHERE p.{pc} = :pid {t_sql} ORDER BY p.sort_order ASC, r.id ASC"),
                params,
            )
            return [dict(r._mapping) for r in rows]

    def query_unattached_pivot(
        self, ctx: RequestContext, pivot_table: str, parent_col: str, parent_id: str, related_col: str, related_res: str, search: str = ""
    ) -> list[dict[str, Any]]:
        pt = _assert_safe_ident(pivot_table)
        pc = _assert_safe_ident(parent_col)
        rc = _assert_safe_ident(related_col)
        rt = self._table(related_res)
        params: dict[str, Any] = {"pid": parent_id}
        clauses = [f"r.id NOT IN (SELECT p.{rc} FROM {pt} p WHERE p.{pc} = :pid)"]
        if ctx.tenant is not None:
            clauses.append("r.tenant_id = :tid")
            params["tid"] = ctx.tenant.id
        if search:
            clauses.append("LOWER(r.label) LIKE :sq")
            params["sq"] = f"%{search.lower()}%"
        with self._session_scope() as sess:
            rows = sess.execute(text(f"SELECT r.* FROM {rt} r WHERE {' AND '.join(clauses)} ORDER BY r.id ASC"), params)
            return [dict(r._mapping) for r in rows]

    def attach_pivot(
        self, ctx: RequestContext, pivot_table: str, parent_col: str, parent_id: str, related_col: str, related_id: str, pivot_data: dict[str, Any] | None = None
    ) -> bool:
        pt = _assert_safe_ident(pivot_table)
        pc = _assert_safe_ident(parent_col)
        rc = _assert_safe_ident(related_col)
        tid = ctx.tenant.id if ctx.tenant else "global"
        with self._session_scope(write=True) as sess:
            exists = sess.execute(
                text(f"SELECT 1 FROM {pt} WHERE tenant_id = :tid AND {pc} = :pid AND {rc} = :rid LIMIT 1"),
                {"tid": tid, "pid": parent_id, "rid": related_id},
            ).first()
            if exists:
                return False
            sess.execute(
                text(f"INSERT INTO {pt} (id, tenant_id, {pc}, {rc}, sort_order) VALUES (:id, :tid, :pid, :rid, :so)"),
                {"id": f"pt-{random_hex(6)}", "tid": tid, "pid": parent_id, "rid": related_id, "so": int((pivot_data or {}).get("sort_order") or 0)},
            )
            return True

    def detach_pivot(
        self, ctx: RequestContext, pivot_table: str, parent_col: str, parent_id: str, related_col: str, related_id: str
    ) -> bool:
        pt = _assert_safe_ident(pivot_table)
        pc = _assert_safe_ident(parent_col)
        rc = _assert_safe_ident(related_col)
        tid = ctx.tenant.id if ctx.tenant else "global"
        with self._session_scope(write=True) as sess:
            res = sess.execute(
                text(f"DELETE FROM {pt} WHERE tenant_id = :tid AND {pc} = :pid AND {rc} = :rid"),
                {"tid": tid, "pid": parent_id, "rid": related_id},
            )
            return (res.rowcount or 0) > 0

    def associate_record(self, ctx: RequestContext, resource: str, record_id: str, foreign_key: str, parent_id: str | None) -> bool:
        table = self._table(resource)
        fk = _assert_safe_ident(foreign_key)
        clauses = ["id = :rid"]
        params: dict[str, Any] = {"pid": parent_id, "rid": record_id}
        if ctx.tenant is not None:
            clauses.append("tenant_id = :tid")
            params["tid"] = ctx.tenant.id
        with self._session_scope(write=True) as sess:
            res = sess.execute(text(f"UPDATE {table} SET {fk} = :pid WHERE {' AND '.join(clauses)}"), params)
            return (res.rowcount or 0) > 0

    def reorder_records(self, ctx: RequestContext, resource: str, ordered_ids: list[str], sort_col: str = "sort_order") -> None:
        table = self._table(resource)
        sc = _assert_safe_ident(sort_col)
        with self._session_scope(write=True) as sess:
            for idx, rid in enumerate(ordered_ids):
                params: dict[str, Any] = {"so": idx + 1, "rid": rid}
                t_sql = ""
                if ctx.tenant is not None:
                    t_sql = "AND tenant_id = :tid"
                    params["tid"] = ctx.tenant.id
                sess.execute(text(f"UPDATE {table} SET {sc} = :so WHERE id = :rid {t_sql}"), params)

    def summarize_records(
        self, ctx: RequestContext, resource: str, query: TableQuery, summarizers: list[dict[str, Any]]
    ) -> dict[str, Any]:
        table = self._table(resource)
        _, join_sql, where_sql, params = self._build_where(ctx, resource, table, query)
        out: dict[str, Any] = {}
        with self._session_scope() as sess:
            for s in summarizers:
                col = _assert_safe_ident(str(s["column"]))
                stype = str(s["type"]).lower()
                fn = {"sum": f"COALESCE(SUM({table}.{col}), 0)", "avg": f"COALESCE(AVG({table}.{col}), 0)", "min": f"MIN({table}.{col})", "max": f"MAX({table}.{col})"}.get(stype, "COUNT(*)")
                val = sess.execute(text(f"SELECT {fn} FROM {table} {join_sql} {where_sql}"), params).scalar_one()
                out[f"{col}.{stype}"] = float(val) if isinstance(val, (int, float)) else val
        return out

    def find_tenant_by_slug(self, slug: str) -> TenantContext | None:
        with self._session_scope() as sess:
            t = sess.query(Tenant).filter(Tenant.slug == slug).first()
            return TenantContext(id=t.id, slug=t.slug, name=t.name, currency=t.default_currency) if t else None

    def find_tenant_by_id(self, tenant_id: str) -> TenantContext | None:
        with self._session_scope() as sess:
            t = sess.query(Tenant).filter(Tenant.id == tenant_id).first()
            return TenantContext(id=t.id, slug=t.slug, name=t.name, currency=t.default_currency) if t else None


class SqlAlchemyStateStore(SqlAlchemySessionMixin):
    def load(self, instance_id: str) -> PanelInstance | None:
        with self._session_scope() as sess:
            row = sess.get(PsPanelInstance, instance_id)
            if not row:
                return None
            return PanelInstance(
                instance_id=row.instance_id,
                panel_id=row.panel_id,
                tenant_id=row.tenant_id,
                principal_id=row.principal_id,
                session_id=row.session_id,
                route_id=row.route_id,
                schema_definition_version=row.schema_definition_version,
                revision=row.revision,
                state=json.loads(row.state_json),
                last_snapshot=json.loads(row.last_snapshot_json),
                expires_at_epoch_ms=row.expires_at_epoch_ms,
            )

    def create(self, instance: PanelInstance) -> None:
        with self._session_scope(write=True) as sess:
            sess.add(
                PsPanelInstance(
                    instance_id=instance.instance_id,
                    panel_id=instance.panel_id,
                    tenant_id=instance.tenant_id,
                    principal_id=instance.principal_id,
                    session_id=instance.session_id,
                    route_id=instance.route_id,
                    schema_definition_version=instance.schema_definition_version,
                    revision=instance.revision,
                    state_json=json.dumps(instance.state),
                    last_snapshot_json=json.dumps(instance.last_snapshot),
                    expires_at_epoch_ms=instance.expires_at_epoch_ms,
                )
            )

    def compare_and_swap(self, instance_id: str, expected_revision: int, next_instance: PanelInstance) -> bool:
        with self._session_scope(write=True) as sess:
            res = sess.execute(
                text(
                    "UPDATE ps_panel_instances SET route_id = :route, schema_definition_version = :sv, "
                    "revision = :rev, state_json = :st, last_snapshot_json = :sn, expires_at_epoch_ms = :exp "
                    "WHERE instance_id = :iid AND revision = :exp_rev"
                ),
                {
                    "route": next_instance.route_id,
                    "sv": next_instance.schema_definition_version,
                    "rev": next_instance.revision,
                    "st": json.dumps(next_instance.state),
                    "sn": json.dumps(next_instance.last_snapshot),
                    "exp": next_instance.expires_at_epoch_ms,
                    "iid": instance_id,
                    "exp_rev": expected_revision,
                },
            )
            return (res.rowcount or 0) == 1

    def delete(self, instance_id: str) -> None:
        with self._session_scope(write=True) as sess:
            row = sess.get(PsPanelInstance, instance_id)
            if row:
                sess.delete(row)

    def health_check(self) -> bool:
        try:
            with self._session_scope() as sess:
                sess.execute(text("SELECT 1"))
            return True
        except Exception:
            return False


class SqlAlchemyIdempotencyLedger(SqlAlchemySessionMixin):
    def acquire_or_replay(self, scope_key: str, idempotency_key: str, payload_hash: str, ttl_seconds: int = 86400) -> IdempotencyLookup:
        with self._session_scope(write=True) as sess:
            row = sess.get(PsIdempotencyLedger, (scope_key, idempotency_key))
            if row:
                if row.payload_hash != payload_hash:
                    return IdempotencyLookup(status="payload_mismatch")
                if row.status == "committed":
                    return IdempotencyLookup(status="committed", outcome=json.loads(row.outcome_json), domain_revision=row.domain_revision)
                return IdempotencyLookup(status="reserved")
            now = datetime.now(timezone.utc)
            exp = now + timedelta(seconds=ttl_seconds)
            sess.add(
                PsIdempotencyLedger(
                    scope_key=scope_key,
                    idempotency_key=idempotency_key,
                    payload_hash=payload_hash,
                    status="in_flight",
                    domain_revision=0,
                    outcome_json="{}",
                    created_at=now.isoformat().replace("+00:00", "Z"),
                    expires_at=exp.isoformat().replace("+00:00", "Z"),
                )
            )
            return IdempotencyLookup(status="reserved")

    def commit_outcome(self, scope_key: str, idempotency_key: str, domain_revision: int, outcome: dict[str, Any]) -> None:
        with self._session_scope(write=True) as sess:
            row = sess.get(PsIdempotencyLedger, (scope_key, idempotency_key))
            if row:
                row.status = "committed"
                row.domain_revision = domain_revision
                row.outcome_json = json.dumps(outcome)


class SqlAlchemyOutboxStore(SqlAlchemySessionMixin):
    def enqueue(self, ctx: RequestContext, effect_id: str, topic: str, payload: dict[str, Any]) -> None:
        with self._session_scope(write=True) as sess:
            existing = sess.query(PsOutbox).filter(PsOutbox.effect_id == effect_id).first()
            if existing:
                return
            sess.add(
                PsOutbox(
                    id=f"obx-{random_hex(6)}",
                    tenant_id=ctx.tenant.id if ctx.tenant else "global",
                    effect_id=effect_id,
                    topic=topic,
                    payload_json=json.dumps(payload),
                    status="pending",
                    attempts=0,
                    created_at=ctx.clock.now_utc().isoformat().replace("+00:00", "Z"),
                )
            )

    def pending(self, tenant_id: str | None = None, limit: int = 100) -> list[dict[str, Any]]:
        with self._session_scope() as sess:
            q = sess.query(PsOutbox).filter(PsOutbox.status == "pending")
            if tenant_id is not None:
                q = q.filter(PsOutbox.tenant_id == tenant_id)
            rows = q.order_by(PsOutbox.created_at.asc()).limit(limit).all()
            return [{"id": r.id, "tenant_id": r.tenant_id, "effect_id": r.effect_id, "topic": r.topic, "payload": json.loads(r.payload_json), "status": r.status} for r in rows]

    def mark_dispatched(self, effect_id: str) -> bool:
        with self._session_scope(write=True) as sess:
            row = sess.query(PsOutbox).filter(PsOutbox.effect_id == effect_id).first()
            if not row:
                return False
            row.status = "dispatched"
            return True


class SqlAlchemyMembershipPolicy(SqlAlchemySessionMixin):
    def can_access_panel(self, ctx: RequestContext) -> bool:
        return ctx.principal is not None

    def can_access_tenant(self, ctx: RequestContext, tenant_id: str) -> bool:
        if not ctx.principal:
            return False
        with self._session_scope() as sess:
            return sess.query(Membership).filter(Membership.tenant_id == tenant_id, Membership.user_id == ctx.principal.id).first() is not None

    def authorize(self, ctx: RequestContext, resource: str, ability: str, record: dict[str, Any] | None = None) -> bool:
        if not ctx.principal or not ctx.tenant:
            return False
        if record is not None and "tenant_id" in record and str(record["tenant_id"]) != ctx.tenant.id:
            return False
        with self._session_scope() as sess:
            m = sess.query(Membership).filter(Membership.tenant_id == ctx.tenant.id, Membership.user_id == ctx.principal.id).first()
            if not m:
                return False
            role = m.role
        if role == "admin":
            return ability in ("viewAny", "view", "create", "update", "delete", "restore", "forceDelete", "replicate", "approve", "export", "import")
        if role == "manager":
            return ability in ("viewAny", "view", "create", "update", "replicate", "approve", "export")
        if role == "viewer":
            return ability in ("viewAny", "view")
        return False

    def masked_fields(self, ctx: RequestContext, resource: str) -> list[str]:
        if resource != "customers":
            return []
        if not ctx.principal or not ctx.tenant:
            return ["tax_id"]
        with self._session_scope() as sess:
            m = sess.query(Membership).filter(Membership.tenant_id == ctx.tenant.id, Membership.user_id == ctx.principal.id).first()
            return [] if (m and m.role == "admin") else ["tax_id"]

    def filter_writable(self, ctx: RequestContext, resource: str, input_data: dict[str, Any], schema_writable_fields: list[str]) -> dict[str, Any]:
        return {k: input_data[k] for k in schema_writable_fields if k in input_data}


class LocalStorageAdapterSqlAlchemy:
    def __init__(self, quarantine_dir: str, durable_dir: str) -> None:
        self._q = Path(quarantine_dir)
        self._d = Path(durable_dir)
        self._q.mkdir(parents=True, exist_ok=True)
        self._d.mkdir(parents=True, exist_ok=True)

    def put_quarantine(self, object_key: str, data: bytes) -> None:
        dest = self._q / Path(object_key).name
        dest.write_bytes(data)

    def exists_quarantine(self, object_key: str) -> bool:
        return (self._q / Path(object_key).name).is_file()

    def promote_to_durable(self, quarantine_key: str, durable_key: str) -> None:
        src = self._q / Path(quarantine_key).name
        dst = self._d / Path(durable_key).name
        if src.is_file():
            dst.write_bytes(src.read_bytes())
            src.unlink(missing_ok=True)

    def exists_durable(self, durable_key: str) -> bool:
        return (self._d / Path(durable_key).name).is_file()

    def delete_quarantine(self, object_key: str) -> None:
        (self._q / Path(object_key).name).unlink(missing_ok=True)
