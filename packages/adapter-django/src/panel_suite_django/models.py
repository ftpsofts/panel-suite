from __future__ import annotations

from django.db import models


class Tenant(models.Model):
    id = models.CharField(max_length=128, primary_key=True)
    slug = models.CharField(max_length=128, unique=True)
    name = models.CharField(max_length=255)
    default_currency = models.CharField(max_length=16, default="USD")
    default_timezone = models.CharField(max_length=64, default="UTC")
    created_at = models.CharField(max_length=64)

    class Meta:
        app_label = "panel_suite_django"
        db_table = "tenants"


class User(models.Model):
    id = models.CharField(max_length=128, primary_key=True)
    email = models.CharField(max_length=255, unique=True)
    name = models.CharField(max_length=255)
    locale = models.CharField(max_length=32, default="en-US")
    timezone = models.CharField(max_length=64, default="America/New_York")
    app_mfa_enabled = models.BooleanField(default=False)
    created_at = models.CharField(max_length=64)

    class Meta:
        app_label = "panel_suite_django"
        db_table = "users"


class Membership(models.Model):
    id = models.CharField(max_length=128, primary_key=True)
    tenant_id = models.CharField(max_length=128)
    user_id = models.CharField(max_length=128)
    role = models.CharField(max_length=64)
    created_at = models.CharField(max_length=64)

    class Meta:
        app_label = "panel_suite_django"
        db_table = "memberships"
        unique_together = [("tenant_id", "user_id")]


class Customer(models.Model):
    id = models.CharField(max_length=128, primary_key=True)
    tenant_id = models.CharField(max_length=128)
    name = models.CharField(max_length=255)
    email = models.CharField(max_length=255)
    country_code = models.CharField(max_length=16)
    tax_id = models.CharField(max_length=128, null=True, blank=True)
    credit_limit = models.FloatField(default=0.0)
    notes = models.TextField(null=True, blank=True)
    is_active = models.BooleanField(default=True)
    version = models.IntegerField(default=1)
    deleted_at = models.CharField(max_length=64, null=True, blank=True)
    created_at = models.CharField(max_length=64)

    class Meta:
        app_label = "panel_suite_django"
        db_table = "customers"
        unique_together = [("tenant_id", "email")]


class Product(models.Model):
    id = models.CharField(max_length=128, primary_key=True)
    tenant_id = models.CharField(max_length=128)
    sku = models.CharField(max_length=128)
    name = models.CharField(max_length=255)
    unit_price = models.FloatField(default=0.0)
    status = models.CharField(max_length=64)
    sort_order = models.IntegerField(default=0)
    version = models.IntegerField(default=1)
    created_at = models.CharField(max_length=64)

    class Meta:
        app_label = "panel_suite_django"
        db_table = "products"
        unique_together = [("tenant_id", "sku")]


class Tag(models.Model):
    id = models.CharField(max_length=128, primary_key=True)
    tenant_id = models.CharField(max_length=128)
    slug = models.CharField(max_length=128)
    label = models.CharField(max_length=255)

    class Meta:
        app_label = "panel_suite_django"
        db_table = "tags"
        unique_together = [("tenant_id", "slug")]


class ProductTag(models.Model):
    id = models.CharField(max_length=128, primary_key=True)
    tenant_id = models.CharField(max_length=128)
    product_id = models.CharField(max_length=128)
    tag_id = models.CharField(max_length=128)
    sort_order = models.IntegerField(default=0)

    class Meta:
        app_label = "panel_suite_django"
        db_table = "product_tags"


class Order(models.Model):
    id = models.CharField(max_length=128, primary_key=True)
    tenant_id = models.CharField(max_length=128)
    customer_id = models.CharField(max_length=128)
    order_number = models.CharField(max_length=128)
    status = models.CharField(max_length=64)
    order_date = models.CharField(max_length=32)
    total_amount = models.FloatField(default=0.0)
    rich_notes_ast = models.TextField(null=True, blank=True)
    version = models.IntegerField(default=1)
    deleted_at = models.CharField(max_length=64, null=True, blank=True)
    created_at = models.CharField(max_length=64)

    class Meta:
        app_label = "panel_suite_django"
        db_table = "orders"
        unique_together = [("tenant_id", "order_number")]


class OrderItem(models.Model):
    id = models.CharField(max_length=128, primary_key=True)
    tenant_id = models.CharField(max_length=128)
    order_id = models.CharField(max_length=128)
    product_id = models.CharField(max_length=128)
    quantity = models.IntegerField(default=1)
    unit_price = models.FloatField(default=0.0)
    sort_order = models.IntegerField(default=0)

    class Meta:
        app_label = "panel_suite_django"
        db_table = "order_items"


class Variant(models.Model):
    id = models.CharField(max_length=128, primary_key=True)
    tenant_id = models.CharField(max_length=128)
    order_item_id = models.CharField(max_length=128)
    attribute_key = models.CharField(max_length=128)
    attribute_value = models.CharField(max_length=255)
    sort_order = models.IntegerField(default=0)

    class Meta:
        app_label = "panel_suite_django"
        db_table = "variants"


class Attachment(models.Model):
    id = models.CharField(max_length=128, primary_key=True)
    tenant_id = models.CharField(max_length=128)
    owner_user_id = models.CharField(max_length=128)
    resource_type = models.CharField(max_length=64, null=True, blank=True)
    resource_id = models.CharField(max_length=128, null=True, blank=True)
    state = models.CharField(max_length=32)
    object_key = models.CharField(max_length=512, unique=True)
    mime_type = models.CharField(max_length=128)
    byte_size = models.IntegerField()
    sha256 = models.CharField(max_length=128)
    fencing_token = models.IntegerField(default=0)
    expires_at = models.CharField(max_length=64, null=True, blank=True)
    created_at = models.CharField(max_length=64)

    class Meta:
        app_label = "panel_suite_django"
        db_table = "attachments"


class Notification(models.Model):
    id = models.CharField(max_length=128, primary_key=True)
    tenant_id = models.CharField(max_length=128)
    user_id = models.CharField(max_length=128)
    title = models.CharField(max_length=255)
    body = models.TextField(null=True, blank=True)
    read_at = models.CharField(max_length=64, null=True, blank=True)
    created_at = models.CharField(max_length=64)

    class Meta:
        app_label = "panel_suite_django"
        db_table = "notifications"


class PsIdempotencyLedger(models.Model):
    pk = models.CompositePrimaryKey("scope_key", "idempotency_key") if hasattr(models, "CompositePrimaryKey") else None
    scope_key = models.CharField(max_length=255)
    idempotency_key = models.CharField(max_length=255)
    payload_hash = models.CharField(max_length=128)
    status = models.CharField(max_length=32)
    domain_revision = models.IntegerField(default=0)
    outcome_json = models.TextField()
    created_at = models.CharField(max_length=64)
    expires_at = models.CharField(max_length=64)

    class Meta:
        app_label = "panel_suite_django"
        db_table = "ps_idempotency_ledger"
        unique_together = [("scope_key", "idempotency_key")]


class PsOutbox(models.Model):
    id = models.CharField(max_length=128, primary_key=True)
    tenant_id = models.CharField(max_length=128)
    effect_id = models.CharField(max_length=128, unique=True)
    topic = models.CharField(max_length=255)
    payload_json = models.TextField()
    status = models.CharField(max_length=32)
    attempts = models.IntegerField(default=0)
    created_at = models.CharField(max_length=64)

    class Meta:
        app_label = "panel_suite_django"
        db_table = "ps_outbox"


class PsPanelInstance(models.Model):
    instance_id = models.CharField(max_length=255, primary_key=True)
    panel_id = models.CharField(max_length=128)
    tenant_id = models.CharField(max_length=128, null=True, blank=True)
    principal_id = models.CharField(max_length=128)
    session_id = models.CharField(max_length=255, null=True, blank=True)
    route_id = models.CharField(max_length=255)
    schema_definition_version = models.CharField(max_length=64)
    revision = models.IntegerField()
    state_json = models.TextField()
    last_snapshot_json = models.TextField()
    expires_at_epoch_ms = models.BigIntegerField()

    class Meta:
        app_label = "panel_suite_django"
        db_table = "ps_panel_instances"
