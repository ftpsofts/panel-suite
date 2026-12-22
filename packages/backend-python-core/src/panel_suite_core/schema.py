from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable


class SchemaNodeId:
    @staticmethod
    def assert_valid_key(key: str) -> None:
        if key == "" or len(key) > 64:
            raise ValueError(f"Invalid stable schema key length: '{key}'")
        for ch in key:
            if not (ch.isalnum() or ch in ("-", "_")):
                raise ValueError(f"Invalid stable schema key '{key}'. Opaque ASCII keys required.")

    @staticmethod
    def form_field(name: str) -> str:
        return f"form/{name}"

    @staticmethod
    def repeater_item(repeater_path: str, item_key: str) -> str:
        SchemaNodeId.assert_valid_key(item_key)
        return f"{repeater_path}#{item_key}"

    @staticmethod
    def child_field(parent_path: str, field_name: str) -> str:
        return f"{parent_path}/{field_name}"

    @staticmethod
    def page_action(action_name: str) -> str:
        return f"page/actions/{action_name}"

    @staticmethod
    def row_action(resource: str, action_name: str) -> str:
        return f"{resource}/table/rows/actions/{action_name}"

    @staticmethod
    def bulk_action(resource: str, action_name: str) -> str:
        return f"{resource}/table/bulk/{action_name}"

    @staticmethod
    def header_action(resource: str, action_name: str) -> str:
        return f"{resource}/table/header/actions/{action_name}"


class MutationJournal:
    def __init__(self, target_id: str | None = None) -> None:
        self._mutations: list[dict[str, Any]] = []
        self._removed_prefixes: list[str] = []
        self._counter = 0
        self.origin_target_id = target_id

    def mark_removed(self, prefix_path: str) -> None:
        self._removed_prefixes.append(prefix_path)

    def is_removed(self, node_path: str) -> bool:
        for p in self._removed_prefixes:
            if node_path == p or node_path.startswith(f"{p}/"):
                return True
        return False

    def record(
        self,
        path: str,
        value: Any,
        origin_target_id: str | None = None,
        reason: str = "reactive_hook",
    ) -> None:
        if self.is_removed(path):
            return
        self._counter += 1
        self._mutations.append(
            {
                "seq": self._counter,
                "path": path,
                "op": "set",
                "value": value,
                "origin_target_id": origin_target_id or self.origin_target_id,
                "reason": reason,
            }
        )

    def entries(self) -> list[dict[str, Any]]:
        return list(self._mutations)


@dataclass
class FieldDefinition:
    name: str
    label: str
    type: str = "text"
    required: bool = False
    live: bool = False
    readonly: bool = False
    writable: bool = True
    masked: bool = False
    dehydrated: bool = True
    default: Any = None
    format_kind: str | None = None
    options: dict[str, str] | None = None
    options_resource: str | None = None
    options_label_column: str = "name"
    schema: list[FieldDefinition] = field(default_factory=list)
    min_items: int | None = None
    max_items: int | None = None
    visible_when: Callable[[dict[str, Any], Any], bool] | None = None
    disabled_when: Callable[[dict[str, Any], Any], bool] | None = None
    required_when: Callable[[dict[str, Any], Any], bool] | None = None
    visible_when_expr: str | None = None
    disabled_when_expr: str | None = None
    required_when_expr: str | None = None
    after_state_updated: Callable[[Any, Callable[[str], Any], Callable[[str, Any, bool], None]], Any] | None = None
    ancestor_mutate: Callable[[dict[str, Any], MutationJournal], dict[str, Any]] | None = None
    component: str | None = None
    helper_text: str | None = None
    rule_in: list[str] | None = None


@dataclass
class ColumnDefinition:
    name: str
    label: str
    sortable: bool = False
    searchable: bool = False
    masked: bool = False
    format_kind: str | None = None
    summarizers: list[dict[str, Any]] = field(default_factory=list)


@dataclass
class ActionDefinition:
    name: str
    label: str
    ability: str = "update"
    requires_confirmation: bool = False
    modal_type: str = "confirmation"
    form_schema: list[FieldDefinition] = field(default_factory=list)
    wizard_steps: list[dict[str, Any]] = field(default_factory=list)
    confirmation_heading: str | None = None
    confirmation_description: str | None = None
    success_title: str | None = None
    before_hook: Callable[..., Any] | None = None
    after_hook: Callable[..., Any] | None = None
    handler: Callable[..., Any] | None = None
    extra_schema: dict[str, Any] = field(default_factory=dict)


@dataclass
class PageDefinition:
    slug: str
    label: str
    navigation_group: str | None = None
    sort: int = 0
    badge: str | None = None
    can_view: Callable[[Any], bool] | None = None
    data_provider: Callable[[Any, Any], dict[str, Any]] | None = None


@dataclass
class WidgetDefinition:
    id: str
    kind: str
    label: str
    lazy: bool = True
    poll_interval_seconds: int | None = None
    required_capabilities: list[str] = field(default_factory=list)
    can_view: Callable[[Any], bool] | None = None
    data_provider: Callable[[Any, Any, Any], dict[str, Any]] | None = None


@dataclass
class ResourceDefinition:
    slug: str
    label: str
    plural_label: str
    table: str
    fields: list[FieldDefinition] = field(default_factory=list)
    columns: list[ColumnDefinition] = field(default_factory=list)
    searchable_columns: list[str] = field(default_factory=list)
    sortable_columns: list[str] = field(default_factory=lambda: ["id"])
    allowed_constraints: list[str] = field(default_factory=list)
    filters: list[dict[str, Any]] = field(default_factory=list)
    relation_managers: list[dict[str, Any]] = field(default_factory=list)
    row_actions: dict[str, ActionDefinition] = field(default_factory=dict)
    bulk_actions: dict[str, ActionDefinition] = field(default_factory=dict)
    header_actions: dict[str, ActionDefinition] = field(default_factory=dict)
    summaries: list[dict[str, Any]] = field(default_factory=list)
    navigation_group: str | None = None
    navigation_badge: str | None = None
    cluster: str | None = None
    soft_deletes: bool = False
    parent_resource: str | None = None
    parent_foreign_key: str | None = None
    join_relation: dict[str, Any] | None = None
    default_group_by: str | None = None
    reorderable: bool = False
    empty_state_heading: str | None = None
    empty_state_description: str | None = None
    required_capabilities: list[str] = field(default_factory=list)
    mutate_before_persist: Callable[[dict[str, Any], Any, str], dict[str, Any]] | None = None
    hydrate_record: Callable[[dict[str, Any], Any, Any], dict[str, Any]] | None = None
    dehydrate_save: Callable[[dict[str, Any], Any, Any, str], Any] | None = None


@dataclass
class PanelDefinition:
    id: str
    brand_name: str
    route_prefix: str = "/admin"
    schema_definition_version: str = "1.0.0"
    resources: dict[str, ResourceDefinition] = field(default_factory=dict)
    pages: list[PageDefinition] = field(default_factory=list)
    widgets: list[WidgetDefinition] = field(default_factory=list)
    navigation_groups: list[str] = field(default_factory=list)
    theme: dict[str, Any] = field(default_factory=lambda: {"primary": "#0f766e", "mode": "light"})
    multi_tenant: bool = True
    mfa_required: bool = False
