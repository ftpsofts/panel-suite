from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
import re
from typing import Any

from django.db import connection, transaction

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
    Customer,
    Membership,
    Notification,
    Order,
    OrderItem,
    Product,
    ProductTag,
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


def _rows_from_cursor(cursor: Any) -> list[dict[str, Any]]:
    cols = [d[0] for d in cursor.description]
    return [dict(zip(cols, r)) for r in cursor.fetchall()]


class DjangoPersistenceAdapter:
    def capabilities(self) -> PersistenceCapabilities:
        return PersistenceCapabilities(
            adapter_name="panel-suite-django",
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
                "pivot_duplicate_keys": True,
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
        with transaction.atomic():
            return fn()

    def health_check(self) -> bool:
        try:
            with connection.cursor() as cur:
                cur.execute("SELECT 1")
                cur.fetchone()
            return True
        except Exception:
            return False

    def query_records(self, ctx: RequestContext, resource: str, query: TableQuery) -> TablePage:
        table = TABLE_MAP.get(resource) or _assert_safe_ident(resource)
        select_sql, from_join_sql, where_sql, params = self._build_where(ctx, resource, table, query)

        with connection.cursor() as cur:
            cur.execute(f"SELECT COUNT(*) {from_join_sql} {where_sql}", params)
            total = int(cur.fetchone()[0] or 0)

            sortable = query.sortable_columns or ("id",)
            sort_col = query.sort if query.sort in sortable else "id"
            sort_map = (query.join_relation or {}).get("sort_map") or {}
            sql_sort_col = _assert_safe_ident(str(sort_map.get(sort_col) or f"{table}.{sort_col}"))
            direction = "DESC" if str(query.direction).lower() == "desc" else "ASC"
            order_sql = f"ORDER BY {sql_sort_col} {direction}" if sort_col == "id" else f"ORDER BY {sql_sort_col} {direction}, {table}.id ASC"

            per_page = max(1, min(500, int(query.per_page or 15)))
            page = max(1, int(query.page or 1))
            offset = (page - 1) * per_page

            cur.execute(
                f"SELECT {select_sql} {from_join_sql} {where_sql} {order_sql} LIMIT %s OFFSET %s",
                [*params, per_page, offset],
            )
            rows = _rows_from_cursor(cur)

        return TablePage(rows=rows, total=total, page=page, per_page=per_page)

    def _build_where(self, ctx: RequestContext, resource: str, table: str, query: TableQuery) -> tuple[str, str, str, list[Any]]:
        selects = [f"{table}.*"]
        from_join = f"FROM {table}"
        clauses: list[str] = []
        params: list[Any] = []

        if query.join_relation:
            rel_table = _assert_safe_ident(str(query.join_relation.get("table", "")))
            local_key = _assert_safe_ident(str(query.join_relation.get("local_key", "")))
            foreign_key = _assert_safe_ident(str(query.join_relation.get("foreign_key", "id")))
            if ctx.tenant:
                from_join += f" LEFT JOIN {rel_table} ON {table}.{local_key} = {rel_table}.{foreign_key} AND {rel_table}.tenant_id = %s"
                params.append(ctx.tenant.id)
            else:
                from_join += f" LEFT JOIN {rel_table} ON {table}.{local_key} = {rel_table}.{foreign_key}"
            for rc, alias in (query.join_relation.get("columns") or {}).items():
                selects.append(f"{rel_table}.{_assert_safe_ident(str(rc))} AS {_assert_safe_ident(str(alias))}")

        if ctx.tenant:
            clauses.append(f"{table}.tenant_id = %s")
            params.append(ctx.tenant.id)
        if resource in SOFT_DELETE_TABLES:
            if query.trashed == "only":
                clauses.append(f"{table}.deleted_at IS NOT NULL")
            elif query.trashed != "with":
                clauses.append(f"{table}.deleted_at IS NULL")

        for k, v in (query.extra_where_equals or {}).items():
            clauses.append(f"{table}.{_assert_safe_ident(k)} = %s")
            params.append(v)

        for k, v in (query.filters or {}).items():
            if isinstance(v, list) and v:
                ph = ", ".join(["%s"] * len(v))
                clauses.append(f"{table}.{_assert_safe_ident(k)} IN ({ph})")
                params.extend(v)
            elif v is not None and v != "":
                clauses.append(f"{table}.{_assert_safe_ident(k)} = %s")
                params.append(v)

        if query.search and query.searchable_columns:
            pat = f"%{_escape_like(query.search).lower()}%"
            or_parts: list[str] = []
            for c in query.searchable_columns:
                qual = _assert_safe_ident(c) if "." in c else f"{table}.{_assert_safe_ident(c)}"
                or_parts.append(f"LOWER({qual}) LIKE %s ESCAPE '\\'")
                params.append(pat)
            clauses.append(f"({' OR '.join(or_parts)})")

        if query.query_builder_ast:
            allowed = list(query.allowed_constraints) if query.allowed_constraints else list(query.sortable_columns or ["id"])
            QueryBuilderValidator.assert_valid(query.query_builder_ast, allowed, self.capabilities())
            qb_sql, qb_params = self._compile_qb(table, query.query_builder_ast)
            if qb_sql:
                clauses.append(qb_sql)
                params.extend(qb_params)

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        return (", ".join(selects), from_join, where_sql, params)

    def _compile_qb(self, table: str, node: dict[str, Any]) -> tuple[str, list[Any]]:
        rules = node.get("rules")
        if isinstance(rules, list):
            comb = " OR " if str(node.get("combinator", "and")).upper() == "OR" else " AND "
            parts: list[str] = []
            params: list[Any] = []
            for ch in rules:
                if isinstance(ch, dict):
                    s, p = self._compile_qb(table, ch)
                    if s:
                        parts.append(s)
                        params.extend(p)
            return (f"({comb.join(parts)})", params) if parts else ("", [])

        constraint = str(node.get("constraint", ""))
        op = str(node.get("operator", "equals"))
        val = node.get("value")
        col = _assert_safe_ident(constraint) if "." in constraint else f"{table}.{_assert_safe_ident(constraint)}"
        if op == "equals":
            return (f"{col} = %s", [_norm_col_val(constraint, val)])
        if op == "not_equals":
            return (f"{col} != %s", [_norm_col_val(constraint, val)])
        if op in ("gt", "after"):
            return (f"{col} > %s", [_norm_col_val(constraint, val)])
        if op == "gte":
            return (f"{col} >= %s", [_norm_col_val(constraint, val)])
        if op in ("lt", "before"):
            return (f"{col} < %s", [_norm_col_val(constraint, val)])
        if op == "lte":
            return (f"{col} <= %s", [_norm_col_val(constraint, val)])
        if op == "is_true":
            return (f"{col} = 1", [])
        if op == "is_false":
            return (f"{col} = 0", [])
        if op == "in":
            arr = val if isinstance(val, list) else [val]
            return (f"{col} IN ({', '.join(['%s'] * len(arr))})", list(arr))
        if op == "contains":
            return (f"LOWER({col}) LIKE %s ESCAPE '\\'", [f"%{_escape_like(str(val or '')).lower()}%"])
        if op == "starts_with":
            return (f"LOWER({col}) LIKE %s ESCAPE '\\'", [f"{_escape_like(str(val or '')).lower()}%"])
        if op == "ends_with":
            return (f"LOWER({col}) LIKE %s ESCAPE '\\'", [f"%{_escape_like(str(val or '')).lower()}"])
        return ("1 = 1", [])

    def find_scoped_record(self, ctx: RequestContext, resource: str, record_id: str) -> dict[str, Any] | None:
        table = TABLE_MAP.get(resource) or _assert_safe_ident(resource)
        clauses = ["id = %s"]
        params: list[Any] = [record_id]
        if ctx.tenant:
            clauses.append("tenant_id = %s")
            params.append(ctx.tenant.id)
        if resource in SOFT_DELETE_TABLES:
            clauses.append("deleted_at IS NULL")
        with connection.cursor() as cur:
            cur.execute(f"SELECT * FROM {table} WHERE {' AND '.join(clauses)} LIMIT 1", params)
            rows = _rows_from_cursor(cur)
        return rows[0] if rows else None

    def create_record(self, ctx: RequestContext, resource: str, data: dict[str, Any]) -> dict[str, Any]:
        table = TABLE_MAP.get(resource) or _assert_safe_ident(resource)
        rec_id = str(data["id"]) if data.get("id") else f"{resource[0]}-{random_hex(8)}"
        now_iso = ctx.clock.now_utc().strftime("%Y-%m-%dT%H:%M:%SZ")
        payload = {**data, "id": rec_id, "tenant_id": ctx.tenant.id if ctx.tenant else None}
        if resource in VERSIONED_TABLES:
            payload["version"] = 1
        if resource in CREATED_AT_TABLES:
            payload["created_at"] = now_iso
        cols = [_assert_safe_ident(k) for k in payload.keys()]
        vals = [_norm_col_val(k, payload[k]) for k in payload.keys()]
        with connection.cursor() as cur:
            cur.execute(f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({', '.join(['%s'] * len(cols))})", vals)
        return self.find_scoped_record(ctx, resource, rec_id) or payload

    def update_record_optimistic(
        self, ctx: RequestContext, resource: str, record_id: str, expected_version: int, data: dict[str, Any]
    ) -> dict[str, Any] | None:
        table = TABLE_MAP.get(resource) or _assert_safe_ident(resource)
        clean = {k: v for k, v in data.items() if k not in ("id", "tenant_id", "version", "created_at")}
        clean["version"] = expected_version + 1
        sets = [f"{_assert_safe_ident(k)} = %s" for k in clean.keys()]
        params: list[Any] = [_norm_col_val(k, clean[k]) for k in clean.keys()]
        wheres = ["id = %s", "version = %s"]
        params.extend([record_id, expected_version])
        if ctx.tenant:
            wheres.append("tenant_id = %s")
            params.append(ctx.tenant.id)
        with connection.cursor() as cur:
            cur.execute(f"UPDATE {table} SET {', '.join(sets)} WHERE {' AND '.join(wheres)}", params)
            if cur.rowcount == 0:
                return None
        return self.find_scoped_record(ctx, resource, record_id)

    def delete_record(self, ctx: RequestContext, resource: str, record_id: str) -> bool:
        table = TABLE_MAP.get(resource) or _assert_safe_ident(resource)
        wheres = ["id = %s"]
        params: list[Any] = [record_id]
        if ctx.tenant:
            wheres.append("tenant_id = %s")
            params.append(ctx.tenant.id)
        with connection.cursor() as cur:
            cur.execute(f"DELETE FROM {table} WHERE {' AND '.join(wheres)}", params)
            return cur.rowcount > 0

    def exists_scoped(self, ctx: RequestContext, resource: str, record_id: str) -> bool:
        return self.find_scoped_record(ctx, resource, record_id) is not None

    def update_record_conditional(
        self, ctx: RequestContext, resource: str, record_id: str, expected_equals: dict[str, Any], data: dict[str, Any]
    ) -> dict[str, Any] | None:
        table = TABLE_MAP.get(resource) or _assert_safe_ident(resource)
        clean = {k: v for k, v in data.items() if k not in ("id", "tenant_id", "created_at")}
        sets = [f"{_assert_safe_ident(k)} = %s" for k in clean.keys()]
        params: list[Any] = [_norm_col_val(k, clean[k]) for k in clean.keys()]
        wheres = ["id = %s"]
        params.append(record_id)
        if ctx.tenant:
            wheres.append("tenant_id = %s")
            params.append(ctx.tenant.id)
        for k, v in expected_equals.items():
            if v is None:
                wheres.append(f"{_assert_safe_ident(k)} IS NULL")
            else:
                wheres.append(f"{_assert_safe_ident(k)} = %s")
                params.append(v)
        with connection.cursor() as cur:
            cur.execute(f"UPDATE {table} SET {', '.join(sets)} WHERE {' AND '.join(wheres)}", params)
            if cur.rowcount == 0:
                return None
        return self.find_scoped_record(ctx, resource, record_id)

    def soft_delete_record(self, ctx: RequestContext, resource: str, record_id: str) -> bool:
        table = TABLE_MAP.get(resource) or _assert_safe_ident(resource)
        now_iso = ctx.clock.now_utc().strftime("%Y-%m-%dT%H:%M:%SZ")
        wheres = ["id = %s", "deleted_at IS NULL"]
        params: list[Any] = [now_iso, record_id]
        if ctx.tenant:
            wheres.append("tenant_id = %s")
            params.append(ctx.tenant.id)
        with connection.cursor() as cur:
            cur.execute(f"UPDATE {table} SET deleted_at = %s WHERE {' AND '.join(wheres)}", params)
            return cur.rowcount > 0

    def restore_record(self, ctx: RequestContext, resource: str, record_id: str) -> bool:
        table = TABLE_MAP.get(resource) or _assert_safe_ident(resource)
        wheres = ["id = %s", "deleted_at IS NOT NULL"]
        params: list[Any] = [record_id]
        if ctx.tenant:
            wheres.append("tenant_id = %s")
            params.append(ctx.tenant.id)
        with connection.cursor() as cur:
            cur.execute(f"UPDATE {table} SET deleted_at = NULL WHERE {' AND '.join(wheres)}", params)
            return cur.rowcount > 0

    def force_delete_record(self, ctx: RequestContext, resource: str, record_id: str) -> bool:
        return self.delete_record(ctx, resource, record_id)

    def find_scoped_record_including_trashed(self, ctx: RequestContext, resource: str, record_id: str) -> dict[str, Any] | None:
        table = TABLE_MAP.get(resource) or _assert_safe_ident(resource)
        wheres = ["id = %s"]
        params: list[Any] = [record_id]
        if ctx.tenant:
            wheres.append("tenant_id = %s")
            params.append(ctx.tenant.id)
        with connection.cursor() as cur:
            cur.execute(f"SELECT * FROM {table} WHERE {' AND '.join(wheres)} LIMIT 1", params)
            rows = _rows_from_cursor(cur)
        return rows[0] if rows else None

    def replicate_record(self, ctx: RequestContext, resource: str, record_id: str, overrides: dict[str, Any] | None = None) -> dict[str, Any] | None:
        src = self.find_scoped_record(ctx, resource, record_id)
        if not src:
            return None
        copy_data = {k: v for k, v in src.items() if k not in ("id", "version", "created_at", "deleted_at")}
        if overrides:
            copy_data.update(overrides)
        return self.create_record(ctx, resource, copy_data)

    def query_attached_pivot(
        self, ctx: RequestContext, pivot_table: str, parent_col: str, parent_id: str, related_col: str, related_res: str
    ) -> list[dict[str, Any]]:
        pt = _assert_safe_ident(pivot_table)
        pc = _assert_safe_ident(parent_col)
        rc = _assert_safe_ident(related_col)
        rel_table = TABLE_MAP.get(related_res) or _assert_safe_ident(related_res)
        wheres = [f"{pt}.{pc} = %s"]
        params: list[Any] = [parent_id]
        if ctx.tenant:
            wheres.extend([f"{rel_table}.tenant_id = %s", f"{pt}.tenant_id = %s"])
            params.extend([ctx.tenant.id, ctx.tenant.id])
        with connection.cursor() as cur:
            cur.execute(
                f"SELECT {rel_table}.*, {pt}.sort_order AS pivot_sort_order FROM {rel_table} INNER JOIN {pt} ON {pt}.{rc} = {rel_table}.id WHERE {' AND '.join(wheres)} ORDER BY {pt}.sort_order ASC, {rel_table}.id ASC",
                params,
            )
            return _rows_from_cursor(cur)

    def query_unattached_pivot(
        self, ctx: RequestContext, pivot_table: str, parent_col: str, parent_id: str, related_col: str, related_res: str, search: str = ""
    ) -> list[dict[str, Any]]:
        pt = _assert_safe_ident(pivot_table)
        pc = _assert_safe_ident(parent_col)
        rc = _assert_safe_ident(related_col)
        rel_table = TABLE_MAP.get(related_res) or _assert_safe_ident(related_res)
        clauses: list[str] = []
        params: list[Any] = []
        if ctx.tenant:
            clauses.append(f"{rel_table}.tenant_id = %s")
            params.append(ctx.tenant.id)
        sub_t = f" AND {pt}.tenant_id = %s" if ctx.tenant else ""
        clauses.append(f"NOT EXISTS (SELECT 1 FROM {pt} WHERE {pt}.{rc} = {rel_table}.id AND {pt}.{pc} = %s{sub_t})")
        params.append(parent_id)
        if ctx.tenant:
            params.append(ctx.tenant.id)
        if search:
            clauses.append(f"LOWER({rel_table}.label) LIKE %s ESCAPE '\\'")
            params.append(f"%{_escape_like(search).lower()}%")
        with connection.cursor() as cur:
            cur.execute(f"SELECT * FROM {rel_table} WHERE {' AND '.join(clauses)} ORDER BY {rel_table}.id ASC LIMIT 100", params)
            return _rows_from_cursor(cur)

    def attach_pivot(
        self, ctx: RequestContext, pivot_table: str, parent_col: str, parent_id: str, related_col: str, related_id: str, pivot_data: dict[str, Any] | None = None
    ) -> bool:
        pt = _assert_safe_ident(pivot_table)
        pc = _assert_safe_ident(parent_col)
        rc = _assert_safe_ident(related_col)
        with connection.cursor() as cur:
            cur.execute(
                f"SELECT 1 FROM {pt} WHERE {pc} = %s AND {rc} = %s{' AND tenant_id = %s' if ctx.tenant else ''} LIMIT 1",
                [parent_id, related_id, ctx.tenant.id] if ctx.tenant else [parent_id, related_id],
            )
            if cur.fetchone():
                return True
            pdata = pivot_data or {}
            pid = str(pdata["id"]) if pdata.get("id") else f"pt-{random_hex(8)}"
            sort_order = int(pdata.get("sort_order") or 0)
            cur.execute(
                f"INSERT INTO {pt} (id, tenant_id, {pc}, {rc}, sort_order) VALUES (%s, %s, %s, %s, %s)",
                [pid, ctx.tenant.id if ctx.tenant else None, parent_id, related_id, sort_order],
            )
        return True

    def detach_pivot(
        self, ctx: RequestContext, pivot_table: str, parent_col: str, parent_id: str, related_col: str, related_id: str
    ) -> bool:
        pt = _assert_safe_ident(pivot_table)
        pc = _assert_safe_ident(parent_col)
        rc = _assert_safe_ident(related_col)
        with connection.cursor() as cur:
            cur.execute(
                f"DELETE FROM {pt} WHERE {pc} = %s AND {rc} = %s{' AND tenant_id = %s' if ctx.tenant else ''}",
                [parent_id, related_id, ctx.tenant.id] if ctx.tenant else [parent_id, related_id],
            )
            return cur.rowcount > 0

    def associate_record(self, ctx: RequestContext, resource: str, record_id: str, foreign_key: str, parent_id: str | None) -> bool:
        table = TABLE_MAP.get(resource) or _assert_safe_ident(resource)
        fk = _assert_safe_ident(foreign_key)
        with connection.cursor() as cur:
            cur.execute(
                f"UPDATE {table} SET {fk} = %s WHERE id = %s{' AND tenant_id = %s' if ctx.tenant else ''}",
                [parent_id, record_id, ctx.tenant.id] if ctx.tenant else [parent_id, record_id],
            )
            return cur.rowcount > 0

    def reorder_records(self, ctx: RequestContext, resource: str, ordered_ids: list[str], sort_col: str = "sort_order") -> None:
        table = TABLE_MAP.get(resource) or _assert_safe_ident(resource)
        col = _assert_safe_ident(sort_col)
        with connection.cursor() as cur:
            for idx, oid in enumerate(ordered_ids):
                cur.execute(
                    f"UPDATE {table} SET {col} = %s WHERE id = %s{' AND tenant_id = %s' if ctx.tenant else ''}",
                    [idx + 1, oid, ctx.tenant.id] if ctx.tenant else [idx + 1, oid],
                )

    def summarize_records(
        self, ctx: RequestContext, resource: str, query: TableQuery, summarizers: list[dict[str, Any]]
    ) -> dict[str, Any]:
        table = TABLE_MAP.get(resource) or _assert_safe_ident(resource)
        _, from_join, where_sql, params = self._build_where(ctx, resource, table, query)
        out: dict[str, Any] = {}
        with connection.cursor() as cur:
            for s in summarizers:
                col = _assert_safe_ident(str(s["column"]))
                t = str(s["type"]).lower()
                qual = f"{table}.{col}"
                if t == "range":
                    cur.execute(f"SELECT MIN({qual}), MAX({qual}) {from_join} {where_sql}", params)
                    r = cur.fetchone()
                    out[f"{s['column']}.range"] = {"min": r[0] if r else None, "max": r[1] if r else None}
                else:
                    fn = {"sum": "SUM", "avg": "AVG", "min": "MIN", "max": "MAX"}.get(t, "COUNT")
                    cur.execute(f"SELECT {fn}({qual}) {from_join} {where_sql}", params)
                    r = cur.fetchone()
                    raw = r[0] if r else None
                    out[f"{s['column']}.{t}"] = int(raw or 0) if t == "count" else (0 if raw is None else float(raw))
        return out

    def find_tenant_by_slug(self, slug: str) -> TenantContext | None:
        t = Tenant.objects.filter(slug=slug).first()
        return TenantContext(id=t.id, slug=t.slug, name=t.name, currency=t.default_currency) if t else None

    def find_tenant_by_id(self, tenant_id: str) -> TenantContext | None:
        t = Tenant.objects.filter(id=tenant_id).first()
        return TenantContext(id=t.id, slug=t.slug, name=t.name, currency=t.default_currency) if t else None


class DjangoStateStore:
    def load(self, instance_id: str) -> PanelInstance | None:
        row = PsPanelInstance.objects.filter(instance_id=instance_id).first()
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
            expires_at_epoch_ms=int(row.expires_at_epoch_ms),
        )

    def create(self, instance: PanelInstance) -> None:
        PsPanelInstance.objects.create(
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

    def compare_and_swap(self, instance_id: str, expected_revision: int, next_instance: PanelInstance) -> bool:
        updated = PsPanelInstance.objects.filter(instance_id=instance_id, revision=expected_revision).update(
            route_id=next_instance.route_id,
            schema_definition_version=next_instance.schema_definition_version,
            revision=next_instance.revision,
            state_json=json.dumps(next_instance.state),
            last_snapshot_json=json.dumps(next_instance.last_snapshot),
            expires_at_epoch_ms=next_instance.expires_at_epoch_ms,
        )
        return updated == 1

    def delete(self, instance_id: str) -> None:
        PsPanelInstance.objects.filter(instance_id=instance_id).delete()

    def health_check(self) -> bool:
        try:
            with connection.cursor() as cur:
                cur.execute("SELECT 1")
            return True
        except Exception:
            return False


class DjangoIdempotencyLedger:
    def acquire_or_replay(self, scope_key: str, idempotency_key: str, payload_hash: str, ttl_seconds: int = 86400) -> IdempotencyLookup:
        with connection.cursor() as cur:
            cur.execute(
                "SELECT payload_hash, status, domain_revision, outcome_json FROM ps_idempotency_ledger WHERE scope_key = %s AND idempotency_key = %s LIMIT 1",
                [scope_key, idempotency_key],
            )
            row = cur.fetchone()
            if row:
                if str(row[0]) != payload_hash:
                    return IdempotencyLookup(status="payload_mismatch")
                if str(row[1]) == "committed":
                    return IdempotencyLookup(
                        status="committed",
                        outcome=json.loads(str(row[3])),
                        domain_revision=int(row[2] or 0),
                    )
                return IdempotencyLookup(status="reserved")
            now = datetime.now(timezone.utc)
            exp = now + timedelta(seconds=ttl_seconds)
            cur.execute(
                "INSERT INTO ps_idempotency_ledger (scope_key, idempotency_key, payload_hash, status, domain_revision, outcome_json, created_at, expires_at) VALUES (%s, %s, %s, 'in_flight', 0, '{}', %s, %s)",
                [scope_key, idempotency_key, payload_hash, now.strftime("%Y-%m-%dT%H:%M:%SZ"), exp.strftime("%Y-%m-%dT%H:%M:%SZ")],
            )
        return IdempotencyLookup(status="reserved")

    def commit_outcome(self, scope_key: str, idempotency_key: str, domain_revision: int, outcome: dict[str, Any]) -> None:
        with connection.cursor() as cur:
            cur.execute(
                "UPDATE ps_idempotency_ledger SET status = 'committed', domain_revision = %s, outcome_json = %s WHERE scope_key = %s AND idempotency_key = %s",
                [domain_revision, json.dumps(outcome), scope_key, idempotency_key],
            )


class DjangoOutboxStore:
    def enqueue(self, ctx: RequestContext, effect_id: str, topic: str, payload: dict[str, Any]) -> None:
        if PsOutbox.objects.filter(effect_id=effect_id).exists():
            return
        PsOutbox.objects.create(
            id=f"obx-{random_hex(8)}",
            tenant_id=ctx.tenant.id if ctx.tenant else "global",
            effect_id=effect_id,
            topic=topic,
            payload_json=json.dumps(payload),
            status="pending",
            attempts=0,
            created_at=ctx.clock.now_utc().strftime("%Y-%m-%dT%H:%M:%SZ"),
        )

    def pending(self, tenant_id: str | None = None, limit: int = 100) -> list[dict[str, Any]]:
        qs = PsOutbox.objects.filter(status="pending")
        if tenant_id:
            qs = qs.filter(tenant_id=tenant_id)
        return list(qs.order_by("created_at").values()[:limit])

    def mark_dispatched(self, effect_id: str) -> bool:
        return PsOutbox.objects.filter(effect_id=effect_id).update(status="dispatched") > 0


class DjangoMembershipPolicy:
    def can_access_panel(self, ctx: RequestContext) -> bool:
        return ctx.principal is not None

    def can_access_tenant(self, ctx: RequestContext, tenant_id: str) -> bool:
        if not ctx.principal:
            return False
        return Membership.objects.filter(tenant_id=tenant_id, user_id=ctx.principal.id).exists()

    def authorize(self, ctx: RequestContext, resource: str, ability: str, record: dict[str, Any] | None = None) -> bool:
        if not ctx.principal or not ctx.tenant:
            return False
        m = Membership.objects.filter(tenant_id=ctx.tenant.id, user_id=ctx.principal.id).first()
        if not m:
            return False
        if record and "tenant_id" in record and str(record["tenant_id"]) != ctx.tenant.id:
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
        m = Membership.objects.filter(tenant_id=ctx.tenant.id, user_id=ctx.principal.id).first()
        return [] if (m and m.role == "admin") else ["tax_id"]

    def filter_writable(self, ctx: RequestContext, resource: str, input_data: dict[str, Any], schema_writable_fields: list[str]) -> dict[str, Any]:
        return {k: input_data[k] for k in schema_writable_fields if k in input_data}


class LocalStorageAdapterPython:
    def __init__(self, quarantine_root: str, durable_root: str) -> None:
        from pathlib import Path
        self.q_root = Path(quarantine_root)
        self.d_root = Path(durable_root)

    def _safe(self, root: Any, object_key: str) -> Any:
        if ".." in object_key or "\x00" in object_key:
            raise ProtocolException("INVALID_PAYLOAD", "Unsafe object key.")
        return root / object_key.lstrip("/")

    def put_quarantine(self, object_key: str, data: bytes) -> None:
        p = self._safe(self.q_root, object_key)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)

    def exists_quarantine(self, object_key: str) -> bool:
        return self._safe(self.q_root, object_key).exists()

    def promote_to_durable(self, quarantine_key: str, durable_key: str) -> None:
        import shutil
        src = self._safe(self.q_root, quarantine_key)
        dst = self._safe(self.d_root, durable_key)
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dst)
        src.unlink(missing_ok=True)

    def exists_durable(self, durable_key: str) -> bool:
        return self._safe(self.d_root, durable_key).exists()

    def delete_quarantine(self, object_key: str) -> None:
        self._safe(self.q_root, object_key).unlink(missing_ok=True)


def migrate_and_seed_django(seed: dict[str, Any]) -> None:
    ddl = [
        "PRAGMA foreign_keys = ON;",
        "CREATE TABLE IF NOT EXISTS tenants (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, default_currency TEXT NOT NULL DEFAULT 'USD', default_timezone TEXT NOT NULL DEFAULT 'UTC', created_at TEXT NOT NULL);",
        "CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, locale TEXT NOT NULL DEFAULT 'en-US', timezone TEXT NOT NULL DEFAULT 'America/New_York', app_mfa_enabled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);",
        "CREATE TABLE IF NOT EXISTS memberships (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(tenant_id, user_id));",
        "CREATE TABLE IF NOT EXISTS customers (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, country_code TEXT NOT NULL, tax_id TEXT NULL, credit_limit REAL NOT NULL DEFAULT 0, notes TEXT NULL, is_active INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT NULL, created_at TEXT NOT NULL, UNIQUE(tenant_id, email));",
        "CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, sku TEXT NOT NULL, name TEXT NOT NULL, unit_price REAL NOT NULL, status TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, UNIQUE(tenant_id, sku));",
        "CREATE TABLE IF NOT EXISTS tags (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, slug TEXT NOT NULL, label TEXT NOT NULL, UNIQUE(tenant_id, slug));",
        "CREATE TABLE IF NOT EXISTS product_tags (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, product_id TEXT NOT NULL, tag_id TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0);",
        "CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, customer_id TEXT NOT NULL, order_number TEXT NOT NULL, status TEXT NOT NULL, order_date TEXT NOT NULL, total_amount REAL NOT NULL DEFAULT 0, rich_notes_ast TEXT NULL, version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT NULL, created_at TEXT NOT NULL, UNIQUE(tenant_id, order_number));",
        "CREATE TABLE IF NOT EXISTS order_items (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, order_id TEXT NOT NULL, product_id TEXT NOT NULL, quantity INTEGER NOT NULL, unit_price REAL NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0);",
        "CREATE TABLE IF NOT EXISTS variants (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, order_item_id TEXT NOT NULL, attribute_key TEXT NOT NULL, attribute_value TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0);",
        "CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, owner_user_id TEXT NOT NULL, resource_type TEXT NULL, resource_id TEXT NULL, state TEXT NOT NULL, object_key TEXT NOT NULL UNIQUE, mime_type TEXT NOT NULL, byte_size INTEGER NOT NULL, sha256 TEXT NOT NULL, fencing_token INTEGER NOT NULL DEFAULT 0, expires_at TEXT NULL, created_at TEXT NOT NULL);",
        "CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, title TEXT NOT NULL, body TEXT NULL, read_at TEXT NULL, created_at TEXT NOT NULL);",
        "CREATE TABLE IF NOT EXISTS ps_idempotency_ledger (scope_key TEXT NOT NULL, idempotency_key TEXT NOT NULL, payload_hash TEXT NOT NULL, status TEXT NOT NULL, domain_revision INTEGER NOT NULL DEFAULT 0, outcome_json TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, PRIMARY KEY (scope_key, idempotency_key));",
        "CREATE TABLE IF NOT EXISTS ps_outbox (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, effect_id TEXT NOT NULL UNIQUE, topic TEXT NOT NULL, payload_json TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);",
        "CREATE TABLE IF NOT EXISTS ps_panel_instances (instance_id TEXT PRIMARY KEY, panel_id TEXT NOT NULL, tenant_id TEXT NULL, principal_id TEXT NOT NULL, session_id TEXT NULL, route_id TEXT NOT NULL, schema_definition_version TEXT NOT NULL, revision INTEGER NOT NULL, state_json TEXT NOT NULL, last_snapshot_json TEXT NOT NULL, expires_at_epoch_ms BIGINT NOT NULL);",
    ]
    with connection.cursor() as cur:
        for stmt in ddl:
            cur.execute(stmt)
    if Tenant.objects.exists():
        return
    model_map: dict[str, Any] = {
        "tenants": Tenant,
        "users": User,
        "memberships": Membership,
        "customers": Customer,
        "products": Product,
        "tags": Tag,
        "product_tags": ProductTag,
        "orders": Order,
        "order_items": OrderItem,
        "variants": Variant,
        "attachments": Attachment,
        "notifications": Notification,
    }
    for key, mdl in model_map.items():
        for row in seed.get(key) or []:
            clean = dict(row)
            for c in clean:
                if c in FLOAT_COLS and clean[c] is not None:
                    clean[c] = float(clean[c])
            mdl.objects.create(**clean)
