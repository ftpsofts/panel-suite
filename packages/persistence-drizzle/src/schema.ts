import { integer, real, sqliteTable, text, uniqueIndex, primaryKey } from 'drizzle-orm/sqlite-core';

export const tenants = sqliteTable('tenants', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  default_currency: text('default_currency').notNull().default('USD'),
  default_timezone: text('default_timezone').notNull().default('UTC'),
  created_at: text('created_at').notNull(),
});

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  locale: text('locale').notNull().default('en-US'),
  timezone: text('timezone').notNull().default('America/New_York'),
  app_mfa_enabled: integer('app_mfa_enabled').notNull().default(0),
  created_at: text('created_at').notNull(),
});

export const memberships = sqliteTable(
  'memberships',
  {
    id: text('id').primaryKey(),
    tenant_id: text('tenant_id').notNull(),
    user_id: text('user_id').notNull(),
    role: text('role').notNull(),
    created_at: text('created_at').notNull(),
  },
  (t) => [uniqueIndex('memberships_tenant_user_idx').on(t.tenant_id, t.user_id)],
);

export const customers = sqliteTable('customers', {
  id: text('id').primaryKey(),
  tenant_id: text('tenant_id').notNull(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  country_code: text('country_code').notNull(),
  tax_id: text('tax_id'),
  credit_limit: real('credit_limit').notNull().default(0),
  notes: text('notes'),
  is_active: integer('is_active').notNull().default(1),
  version: integer('version').notNull().default(1),
  deleted_at: text('deleted_at'),
  created_at: text('created_at').notNull(),
});

export const products = sqliteTable('products', {
  id: text('id').primaryKey(),
  tenant_id: text('tenant_id').notNull(),
  sku: text('sku').notNull(),
  name: text('name').notNull(),
  unit_price: real('unit_price').notNull(),
  status: text('status').notNull(),
  sort_order: integer('sort_order').notNull().default(0),
  version: integer('version').notNull().default(1),
  created_at: text('created_at').notNull(),
});

export const tags = sqliteTable('tags', {
  id: text('id').primaryKey(),
  tenant_id: text('tenant_id').notNull(),
  slug: text('slug').notNull(),
  label: text('label').notNull(),
});

export const productTags = sqliteTable('product_tags', {
  id: text('id').primaryKey(),
  tenant_id: text('tenant_id').notNull(),
  product_id: text('product_id').notNull(),
  tag_id: text('tag_id').notNull(),
  sort_order: integer('sort_order').notNull().default(0),
});

export const orders = sqliteTable('orders', {
  id: text('id').primaryKey(),
  tenant_id: text('tenant_id').notNull(),
  customer_id: text('customer_id').notNull(),
  order_number: text('order_number').notNull(),
  status: text('status').notNull(),
  order_date: text('order_date').notNull(),
  total_amount: real('total_amount').notNull().default(0),
  rich_notes_ast: text('rich_notes_ast'),
  version: integer('version').notNull().default(1),
  deleted_at: text('deleted_at'),
  created_at: text('created_at').notNull(),
});

export const orderItems = sqliteTable('order_items', {
  id: text('id').primaryKey(),
  tenant_id: text('tenant_id').notNull(),
  order_id: text('order_id').notNull(),
  product_id: text('product_id').notNull(),
  quantity: integer('quantity').notNull(),
  unit_price: real('unit_price').notNull(),
  sort_order: integer('sort_order').notNull().default(0),
});

export const variants = sqliteTable('variants', {
  id: text('id').primaryKey(),
  tenant_id: text('tenant_id').notNull(),
  order_item_id: text('order_item_id').notNull(),
  attribute_key: text('attribute_key').notNull(),
  attribute_value: text('attribute_value').notNull(),
  sort_order: integer('sort_order').notNull().default(0),
});

export const attachments = sqliteTable('attachments', {
  id: text('id').primaryKey(),
  tenant_id: text('tenant_id').notNull(),
  owner_user_id: text('owner_user_id').notNull(),
  resource_type: text('resource_type'),
  resource_id: text('resource_id'),
  state: text('state').notNull(),
  object_key: text('object_key').notNull().unique(),
  mime_type: text('mime_type').notNull(),
  byte_size: integer('byte_size').notNull(),
  sha256: text('sha256').notNull(),
  fencing_token: integer('fencing_token').notNull().default(0),
  expires_at: text('expires_at'),
  created_at: text('created_at').notNull(),
});

export const notifications = sqliteTable('notifications', {
  id: text('id').primaryKey(),
  tenant_id: text('tenant_id').notNull(),
  user_id: text('user_id').notNull(),
  title: text('title').notNull(),
  body: text('body'),
  read_at: text('read_at'),
  created_at: text('created_at').notNull(),
});

export const psIdempotencyLedger = sqliteTable(
  'ps_idempotency_ledger',
  {
    scope_key: text('scope_key').notNull(),
    idempotency_key: text('idempotency_key').notNull(),
    payload_hash: text('payload_hash').notNull(),
    status: text('status').notNull(),
    domain_revision: integer('domain_revision').notNull().default(0),
    outcome_json: text('outcome_json').notNull(),
    created_at: text('created_at').notNull(),
    expires_at: text('expires_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.scope_key, t.idempotency_key] })],
);

export const psOutbox = sqliteTable('ps_outbox', {
  id: text('id').primaryKey(),
  tenant_id: text('tenant_id').notNull(),
  effect_id: text('effect_id').notNull().unique(),
  topic: text('topic').notNull(),
  payload_json: text('payload_json').notNull(),
  status: text('status').notNull(),
  attempts: integer('attempts').notNull().default(0),
  created_at: text('created_at').notNull(),
});

export const psPanelInstances = sqliteTable('ps_panel_instances', {
  instance_id: text('instance_id').primaryKey(),
  panel_id: text('panel_id').notNull(),
  tenant_id: text('tenant_id'),
  principal_id: text('principal_id').notNull(),
  session_id: text('session_id'),
  route_id: text('route_id').notNull(),
  schema_definition_version: text('schema_definition_version').notNull(),
  revision: integer('revision').notNull(),
  state_json: text('state_json').notNull(),
  last_snapshot_json: text('last_snapshot_json').notNull(),
  expires_at_epoch_ms: integer('expires_at_epoch_ms').notNull(),
});

export const schema = {
  tenants,
  users,
  memberships,
  customers,
  products,
  tags,
  productTags,
  orders,
  orderItems,
  variants,
  attachments,
  notifications,
  psIdempotencyLedger,
  psOutbox,
  psPanelInstances,
};
