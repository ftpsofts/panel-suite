from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Iterator, Protocol, runtime_checkable


@dataclass(frozen=True)
class Principal:
    id: str
    guard: str
    model_type: str
    roles: tuple[str, ...] = ()
    attributes: dict[str, Any] = field(default_factory=dict)

    def has_role(self, role: str) -> bool:
        return role in self.roles


@dataclass(frozen=True)
class TenantContext:
    id: str
    slug: str
    name: str
    currency: str = "USD"
    attributes: dict[str, Any] = field(default_factory=dict)


class ClockPort(Protocol):
    def now_utc(self) -> datetime: ...
    def now_millis(self) -> int: ...


class SystemClock:
    def now_utc(self) -> datetime:
        return datetime.now(timezone.utc)

    def now_millis(self) -> int:
        return int(self.now_utc().timestamp() * 1000)


class FixedClock:
    def __init__(self, iso_utc: str) -> None:
        norm = iso_utc[:-1] + "+00:00" if iso_utc.endswith("Z") else iso_utc
        dt = datetime.fromisoformat(norm)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        self._dt = dt.astimezone(timezone.utc)

    def now_utc(self) -> datetime:
        return self._dt

    def now_millis(self) -> int:
        return int(self._dt.timestamp() * 1000)


@dataclass(frozen=True)
class RequestContext:
    correlation_id: str
    panel_id: str
    principal: Principal | None = None
    session_id: str | None = None
    tenant: TenantContext | None = None
    locale: str = "en-US"
    timezone: str = "America/New_York"
    currency: str = "USD"
    trusted_origin: str = "http://localhost"
    clock: ClockPort = field(default_factory=SystemClock)

    @property
    def actor_id(self) -> str:
        return self.principal.id if self.principal else "anonymous"


# Task-scoped immutable carrier for transport adapters only (ADR-0002); core dispatch never reads globals.
_REQUEST_CTX_VAR: ContextVar[RequestContext | None] = ContextVar("panel_suite_request_ctx", default=None)


@contextmanager
def bind_request_context(ctx: RequestContext) -> Iterator[RequestContext]:
    token = _REQUEST_CTX_VAR.set(ctx)
    try:
        yield ctx
    finally:
        _REQUEST_CTX_VAR.reset(token)


def current_request_context() -> RequestContext | None:
    return _REQUEST_CTX_VAR.get()


@dataclass
class TableQuery:
    search: str = ""
    sort: str = "id"
    direction: str = "asc"
    page: int = 1
    per_page: int = 15
    searchable_columns: tuple[str, ...] = ()
    sortable_columns: tuple[str, ...] = ("id",)
    filters: dict[str, Any] = field(default_factory=dict)
    query_builder_ast: dict[str, Any] | None = None
    allowed_constraints: tuple[str, ...] = ()
    group_by: str | None = None
    extra_where_equals: dict[str, Any] = field(default_factory=dict)
    join_relation: dict[str, Any] | None = None
    trashed: str = "without"


@dataclass
class TablePage:
    rows: list[dict[str, Any]]
    total: int
    page: int
    per_page: int


@dataclass
class PanelInstance:
    instance_id: str
    panel_id: str
    tenant_id: str | None
    principal_id: str
    session_id: str | None
    route_id: str
    schema_definition_version: str
    revision: int
    state: dict[str, Any]
    last_snapshot: dict[str, Any]
    expires_at_epoch_ms: int


@dataclass(frozen=True)
class PersistenceCapabilities:
    adapter_name: str
    adapter_version: str
    profile: str
    operations: dict[str, bool]
    transactions: dict[str, bool]

    def has_capability_key(self, key: str) -> bool:
        if key.startswith("persistence.operations."):
            op = key.removeprefix("persistence.operations.")
            return bool(self.operations.get(op, False))
        if key.startswith("persistence.transactions."):
            tx = key.removeprefix("persistence.transactions.")
            return bool(self.transactions.get(tx, False))
        return False

    def to_manifest(self) -> dict[str, Any]:
        return {
            "adapter_name": self.adapter_name,
            "adapter_version": self.adapter_version,
            "profile": self.profile,
            "operations": dict(self.operations),
            "transactions": dict(self.transactions),
        }


@runtime_checkable
class PersistencePort(Protocol):
    def capabilities(self) -> PersistenceCapabilities: ...
    def transaction(self, fn: Any) -> Any: ...
    def health_check(self) -> bool: ...
    def query_records(self, ctx: RequestContext, resource: str, query: TableQuery) -> TablePage: ...
    def find_scoped_record(self, ctx: RequestContext, resource: str, record_id: str) -> dict[str, Any] | None: ...
    def create_record(self, ctx: RequestContext, resource: str, data: dict[str, Any]) -> dict[str, Any]: ...
    def update_record_optimistic(
        self, ctx: RequestContext, resource: str, record_id: str, expected_version: int, data: dict[str, Any]
    ) -> dict[str, Any] | None: ...
    def delete_record(self, ctx: RequestContext, resource: str, record_id: str) -> bool: ...
    def exists_scoped(self, ctx: RequestContext, resource: str, record_id: str) -> bool: ...


@runtime_checkable
class ConditionalUpdatePort(Protocol):
    def update_record_conditional(
        self, ctx: RequestContext, resource: str, record_id: str, expected_equals: dict[str, Any], data: dict[str, Any]
    ) -> dict[str, Any] | None: ...


@runtime_checkable
class SoftDeletePersistencePort(Protocol):
    def soft_delete_record(self, ctx: RequestContext, resource: str, record_id: str) -> bool: ...
    def restore_record(self, ctx: RequestContext, resource: str, record_id: str) -> bool: ...
    def force_delete_record(self, ctx: RequestContext, resource: str, record_id: str) -> bool: ...
    def find_scoped_record_including_trashed(
        self, ctx: RequestContext, resource: str, record_id: str
    ) -> dict[str, Any] | None: ...
    def replicate_record(
        self, ctx: RequestContext, resource: str, record_id: str, overrides: dict[str, Any] | None = None
    ) -> dict[str, Any] | None: ...


@runtime_checkable
class RelationalPersistencePort(Protocol):
    def query_attached_pivot(
        self, ctx: RequestContext, pivot_table: str, parent_col: str, parent_id: str, related_col: str, related_res: str
    ) -> list[dict[str, Any]]: ...
    def query_unattached_pivot(
        self, ctx: RequestContext, pivot_table: str, parent_col: str, parent_id: str, related_col: str, related_res: str, search: str = ""
    ) -> list[dict[str, Any]]: ...
    def attach_pivot(
        self, ctx: RequestContext, pivot_table: str, parent_col: str, parent_id: str, related_col: str, related_id: str, pivot_data: dict[str, Any] | None = None
    ) -> bool: ...
    def detach_pivot(
        self, ctx: RequestContext, pivot_table: str, parent_col: str, parent_id: str, related_col: str, related_id: str
    ) -> bool: ...
    def associate_record(
        self, ctx: RequestContext, resource: str, record_id: str, foreign_key: str, parent_id: str | None
    ) -> bool: ...
    def reorder_records(self, ctx: RequestContext, resource: str, ordered_ids: list[str], sort_col: str = "sort_order") -> None: ...
    def summarize_records(
        self, ctx: RequestContext, resource: str, query: TableQuery, summarizers: list[dict[str, Any]]
    ) -> dict[str, Any]: ...


@runtime_checkable
class TenantDirectoryPort(Protocol):
    def find_tenant_by_slug(self, slug: str) -> TenantContext | None: ...
    def find_tenant_by_id(self, tenant_id: str) -> TenantContext | None: ...


@runtime_checkable
class StateStorePort(Protocol):
    def load(self, instance_id: str) -> PanelInstance | None: ...
    def create(self, instance: PanelInstance) -> None: ...
    def compare_and_swap(self, instance_id: str, expected_revision: int, next_instance: PanelInstance) -> bool: ...
    def delete(self, instance_id: str) -> None: ...
    def health_check(self) -> bool: ...


@dataclass(frozen=True)
class IdempotencyLookup:
    status: str  # 'reserved' | 'committed' | 'payload_mismatch'
    outcome: dict[str, Any] | None = None
    domain_revision: int = 0


@runtime_checkable
class IdempotencyLedgerPort(Protocol):
    def acquire_or_replay(self, scope_key: str, idempotency_key: str, payload_hash: str, ttl_seconds: int = 86400) -> IdempotencyLookup: ...
    def commit_outcome(self, scope_key: str, idempotency_key: str, domain_revision: int, outcome: dict[str, Any]) -> None: ...


@runtime_checkable
class PolicyPort(Protocol):
    def can_access_panel(self, ctx: RequestContext) -> bool: ...
    def can_access_tenant(self, ctx: RequestContext, tenant_id: str) -> bool: ...
    def authorize(self, ctx: RequestContext, resource: str, ability: str, record: dict[str, Any] | None = None) -> bool: ...
    def masked_fields(self, ctx: RequestContext, resource: str) -> list[str]: ...
    def filter_writable(self, ctx: RequestContext, resource: str, input_data: dict[str, Any], schema_writable_fields: list[str]) -> dict[str, Any]: ...


@runtime_checkable
class StoragePort(Protocol):
    def put_quarantine(self, object_key: str, data: bytes) -> None: ...
    def exists_quarantine(self, object_key: str) -> bool: ...
    def promote_to_durable(self, quarantine_key: str, durable_key: str) -> None: ...
    def exists_durable(self, durable_key: str) -> bool: ...
    def delete_quarantine(self, object_key: str) -> None: ...


@runtime_checkable
class LockPort(Protocol):
    def acquire(self, resource_key: str, owner: str, ttl_ms: int = 5000) -> dict[str, Any] | None: ...
    def release(self, resource_key: str, owner: str) -> None: ...
    def health_check(self) -> bool: ...


@runtime_checkable
class OutboxPort(Protocol):
    def enqueue(self, ctx: RequestContext, effect_id: str, topic: str, payload: dict[str, Any]) -> None: ...
    def pending(self, tenant_id: str | None = None, limit: int = 100) -> list[dict[str, Any]]: ...
    def mark_dispatched(self, effect_id: str) -> bool: ...
