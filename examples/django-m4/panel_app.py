from __future__ import annotations

from typing import Any

from panel_suite_core import (
    ActionDefinition,
    ColumnDefinition,
    FieldDefinition,
    MutationJournal,
    PageDefinition,
    PanelDefinition,
    PersistencePort,
    RequestContext,
    ResourceDefinition,
    TableQuery,
    WidgetDefinition,
)


def build_reference_domain_panel() -> PanelDefinition:
    def _after_country_update(state: Any, _get: Any, set_fn: Any) -> None:
        prefix = "CA-" if state == "CA" else "DE-" if state == "DE" else "US-"
        set_fn("notes", f"Tax Prefix: {prefix}", False)

    customers = ResourceDefinition(
        slug="customers",
        label="Customer",
        plural_label="Customers",
        table="customers",
        navigation_group="CRM",
        soft_deletes=True,
        searchable_columns=["name", "email"],
        sortable_columns=["id", "name", "email", "country_code", "credit_limit"],
        fields=[
            FieldDefinition(name="name", label="Name", type="text", required=True),
            FieldDefinition(name="email", label="Email", type="email", required=True),
            FieldDefinition(
                name="country_code",
                label="Country",
                type="select",
                required=True,
                live=True,
                default="US",
                options={"US": "United States", "CA": "Canada", "DE": "Germany"},
                after_state_updated=_after_country_update,
            ),
            FieldDefinition(name="tax_id", label="Tax ID", type="text", masked=True),
            FieldDefinition(name="credit_limit", label="Credit Limit", type="decimal", required=True, default="0.00", format_kind="currency"),
            FieldDefinition(name="notes", label="Notes", type="textarea"),
        ],
        columns=[
            ColumnDefinition(name="name", label="Name", sortable=True, searchable=True),
            ColumnDefinition(name="email", label="Email", sortable=True, searchable=True),
            ColumnDefinition(name="country_code", label="Country", sortable=True),
            ColumnDefinition(name="tax_id", label="Tax ID", masked=True),
            ColumnDefinition(name="credit_limit", label="Credit Limit", format_kind="currency", sortable=True),
        ],
    )

    def _order_items_ancestor(form: dict[str, Any], journal: MutationJournal) -> dict[str, Any]:
        items = form.get("order_items") or {}
        total = 0.0
        for key, item in items.items():
            if journal.is_removed(f"form/order_items#{key}"):
                continue
            qty = float(item.get("quantity") or 0)
            price = float(item.get("unit_price") or 0)
            total += qty * price
        return {**form, "total_amount": f"{total:.4f}"}

    def _approve_bulk(_data: dict[str, Any], meta: dict[str, Any]) -> dict[str, Any]:
        p: PersistencePort = meta["persistence"]
        ctx: RequestContext = meta["ctx"]
        rec: dict[str, Any] = meta["record"]
        p.update_record_optimistic(ctx, "orders", str(rec["id"]), int(rec["version"]), {"status": "approved"})
        return {"approved": rec["id"]}

    def _hydrate_order(record: dict[str, Any], ctx: RequestContext, p: PersistencePort) -> dict[str, Any]:
        items_page = p.query_records(ctx, "order_items", TableQuery(per_page=100))
        variants_page = p.query_records(ctx, "variants", TableQuery(per_page=100))
        by_item: dict[str, dict[str, dict[str, Any]]] = {}
        for v in variants_page.rows:
            oi = str(v["order_item_id"])
            by_item.setdefault(oi, {})[str(v["id"])] = v
        keyed: dict[str, dict[str, Any]] = {}
        for it in items_page.rows:
            if str(it["order_id"]) != str(record["id"]):
                continue
            it_id = str(it["id"])
            keyed[it_id] = {**it, "variants": by_item.get(it_id, {})}
        return {**record, "order_items": keyed}

    orders = ResourceDefinition(
        slug="orders",
        label="Order",
        plural_label="Orders",
        table="orders",
        navigation_group="Sales",
        soft_deletes=True,
        searchable_columns=["order_number", "status"],
        sortable_columns=["id", "order_number", "customer.name", "status", "order_date", "total_amount"],
        join_relation={
            "table": "customers",
            "local_key": "customer_id",
            "foreign_key": "id",
            "columns": {"name": "customer_name"},
            "sort_map": {"customer.name": "customers.name"},
        },
        fields=[
            FieldDefinition(name="customer_id", label="Customer", type="select", required=True, options_resource="customers", options_label_column="name"),
            FieldDefinition(name="order_number", label="Order Number", type="text", required=True),
            FieldDefinition(name="status", label="Status", type="select", required=True, default="draft", options={"draft": "Draft", "pending": "Pending", "approved": "Approved", "cancelled": "Cancelled"}),
            FieldDefinition(name="order_date", label="Order Date", type="date", required=True, default="2026-12-22", format_kind="date"),
            FieldDefinition(name="total_amount", label="Total Amount", type="decimal", writable=False, readonly=True, default="0.0000", format_kind="currency"),
            FieldDefinition(name="rich_notes_ast", label="Rich Notes", type="richtext"),
            FieldDefinition(
                name="order_items",
                label="Line Items",
                type="repeater",
                dehydrated=False,
                schema=[
                    FieldDefinition(name="product_id", label="Product", type="text", default="p-1"),
                    FieldDefinition(name="quantity", label="Qty", type="decimal", default="1"),
                    FieldDefinition(name="unit_price", label="Unit Price", type="decimal", default="19.5000"),
                    FieldDefinition(
                        name="variants",
                        label="Variants",
                        type="repeater",
                        schema=[
                            FieldDefinition(name="attribute_key", label="Key", type="text", default="color"),
                            FieldDefinition(name="attribute_value", label="Value", type="text", default="black"),
                        ],
                    ),
                ],
                ancestor_mutate=_order_items_ancestor,
            ),
        ],
        columns=[
            ColumnDefinition(name="order_number", label="Order #", sortable=True, searchable=True),
            ColumnDefinition(name="customer.name", label="Customer", sortable=True),
            ColumnDefinition(name="status", label="Status", sortable=True),
            ColumnDefinition(name="order_date", label="Order Date", format_kind="date", sortable=True),
            ColumnDefinition(name="total_amount", label="Total", format_kind="currency", sortable=True),
        ],
        bulk_actions={
            "approve": ActionDefinition(
                name="approve",
                label="Approve",
                ability="approve",
                requires_confirmation=True,
                success_title="Approved",
                handler=_approve_bulk,
            )
        },
        hydrate_record=_hydrate_order,
    )

    products = ResourceDefinition(
        slug="products",
        label="Product",
        plural_label="Products",
        table="products",
        navigation_group="Catalog",
        searchable_columns=["sku", "name"],
        sortable_columns=["id", "sku", "name", "unit_price", "status", "sort_order"],
        allowed_constraints=["status", "unit_price", "name"],
        relation_managers=[
            {
                "name": "tags",
                "pivot_table": "product_tags",
                "parent_column": "product_id",
                "related_column": "tag_id",
                "related_resource": "tags",
            }
        ],
        fields=[
            FieldDefinition(name="sku", label="SKU", type="text", required=True),
            FieldDefinition(name="name", label="Name", type="text", required=True),
            FieldDefinition(name="unit_price", label="Unit Price", type="decimal", format_kind="currency"),
            FieldDefinition(name="status", label="Status", type="select", options={"draft": "Draft", "active": "Active", "archived": "Archived"}),
            FieldDefinition(name="sort_order", label="Sort Order", type="text"),
        ],
        columns=[
            ColumnDefinition(name="sku", label="SKU", sortable=True, searchable=True),
            ColumnDefinition(name="name", label="Name", sortable=True, searchable=True),
            ColumnDefinition(name="unit_price", label="Price", format_kind="currency", sortable=True),
            ColumnDefinition(name="status", label="Status", sortable=True),
        ],
    )

    tags = ResourceDefinition(
        slug="tags",
        label="Tag",
        plural_label="Tags",
        table="tags",
        navigation_group="Catalog",
        searchable_columns=["slug", "label"],
        sortable_columns=["id", "slug", "label"],
        fields=[
            FieldDefinition(name="slug", label="Slug", type="text", required=True),
            FieldDefinition(name="label", label="Label", type="text", required=True),
        ],
        columns=[
            ColumnDefinition(name="slug", label="Slug", sortable=True, searchable=True),
            ColumnDefinition(name="label", label="Label", sortable=True, searchable=True),
        ],
    )

    def _widget_data(c: RequestContext, p: Any, fmt: Any) -> dict[str, Any]:
        sums = p.summarize_records(c, "orders", TableQuery(), [{"column": "total_amount", "type": "sum"}])
        return {"stats": {"total_revenue": fmt.format_value(float(sums.get("total_amount.sum") or 0), "currency", c)}}

    revenue_widget = WidgetDefinition(
        id="revenue-stats",
        kind="stats",
        label="Revenue Stats",
        lazy=True,
        poll_interval_seconds=30,
        required_capabilities=["persistence.operations.aggregates_and_counts"],
        can_view=lambda c: c.principal is not None and "admin" in c.principal.roles,
        data_provider=_widget_data,
    )

    return PanelDefinition(
        id="admin",
        brand_name="Panel Suite Admin",
        route_prefix="/admin",
        resources={"customers": customers, "orders": orders, "products": products, "tags": tags},
        navigation_groups=["CRM", "Sales", "Catalog"],
        pages=[PageDefinition(slug="dashboard", label="Dashboard", sort=-100)],
        widgets=[revenue_widget],
    )
