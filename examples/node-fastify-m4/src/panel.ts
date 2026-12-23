import {
  MutationJournal,
  type PanelDefinition,
  type PersistencePort,
  type RequestContext,
  type ResourceDefinition,
  type WidgetDefinition,
} from '@ftpsofts/panel-suite-backend-node-core';

export function buildReferenceDomainPanel(): PanelDefinition {
  const customers: ResourceDefinition = {
    slug: 'customers',
    label: 'Customer',
    pluralLabel: 'Customers',
    table: 'customers',
    navigationGroup: 'CRM',
    softDeletes: true,
    searchableColumns: ['name', 'email'],
    sortableColumns: ['id', 'name', 'email', 'country_code', 'credit_limit'],
    fields: [
      { name: 'name', label: 'Name', type: 'text', required: true },
      { name: 'email', label: 'Email', type: 'email', required: true },
      {
        name: 'country_code',
        label: 'Country',
        type: 'select',
        required: true,
        live: true,
        default: 'US',
        options: { US: 'United States', CA: 'Canada', DE: 'Germany' },
        afterStateUpdated: (state, _get, set) => {
          const prefix = state === 'CA' ? 'CA-' : state === 'DE' ? 'DE-' : 'US-';
          set('notes', `Tax Prefix: ${prefix}`, false);
        },
      },
      { name: 'tax_id', label: 'Tax ID', type: 'text', masked: true },
      { name: 'credit_limit', label: 'Credit Limit', type: 'decimal', required: true, default: '0.00', formatKind: 'currency' },
      { name: 'notes', label: 'Notes', type: 'textarea' },
    ],
    columns: [
      { name: 'name', label: 'Name', sortable: true, searchable: true },
      { name: 'email', label: 'Email', sortable: true, searchable: true },
      { name: 'country_code', label: 'Country', sortable: true },
      { name: 'tax_id', label: 'Tax ID', masked: true },
      { name: 'credit_limit', label: 'Credit Limit', formatKind: 'currency', sortable: true },
    ],
  };

  const orders: ResourceDefinition = {
    slug: 'orders',
    label: 'Order',
    pluralLabel: 'Orders',
    table: 'orders',
    navigationGroup: 'Sales',
    softDeletes: true,
    searchableColumns: ['order_number', 'status'],
    sortableColumns: ['id', 'order_number', 'customer.name', 'status', 'order_date', 'total_amount'],
    joinRelation: {
      table: 'customers',
      local_key: 'customer_id',
      foreign_key: 'id',
      columns: { name: 'customer_name' },
      sort_map: { 'customer.name': 'customers.name' },
    },
    fields: [
      { name: 'customer_id', label: 'Customer', type: 'select', required: true, optionsResource: 'customers', optionsLabelColumn: 'name' },
      { name: 'order_number', label: 'Order Number', type: 'text', required: true },
      { name: 'status', label: 'Status', type: 'select', required: true, default: 'draft', options: { draft: 'Draft', pending: 'Pending', approved: 'Approved', cancelled: 'Cancelled' } },
      { name: 'order_date', label: 'Order Date', type: 'date', required: true, default: '2026-12-22', formatKind: 'date' },
      { name: 'total_amount', label: 'Total Amount', type: 'decimal', writable: false, readonly: true, default: '0.0000', formatKind: 'currency' },
      { name: 'rich_notes_ast', label: 'Rich Notes', type: 'richtext' },
      {
        name: 'order_items',
        label: 'Line Items',
        type: 'repeater',
        dehydrated: false,
        schema: [
          { name: 'product_id', label: 'Product', type: 'text', default: 'p-1' },
          { name: 'quantity', label: 'Qty', type: 'decimal', default: '1' },
          { name: 'unit_price', label: 'Unit Price', type: 'decimal', default: '19.5000' },
          {
            name: 'variants',
            label: 'Variants',
            type: 'repeater',
            schema: [
              { name: 'attribute_key', label: 'Key', type: 'text', default: 'color' },
              { name: 'attribute_value', label: 'Value', type: 'text', default: 'black' },
            ],
          },
        ],
        ancestorMutate: (form, journal: MutationJournal) => {
          let sum = 0;
          const items = (form.order_items ?? {}) as Record<string, Record<string, unknown>>;
          for (const [k, item] of Object.entries(items)) {
            if (journal.isRemoved(`form/order_items#${k}`)) continue;
            sum += Number(item.quantity ?? 0) * Number(item.unit_price ?? 0);
          }
          return { ...form, total_amount: sum.toFixed(4) };
        },
      },
    ],
    columns: [
      { name: 'order_number', label: 'Order #', sortable: true, searchable: true },
      { name: 'customer.name', label: 'Customer', sortable: true },
      { name: 'status', label: 'Status', sortable: true },
      { name: 'order_date', label: 'Order Date', formatKind: 'date', sortable: true },
      { name: 'total_amount', label: 'Total', formatKind: 'currency', sortable: true },
    ],
    bulkActions: [
      {
        name: 'approve',
        label: 'Approve',
        ability: 'approve',
        requiresConfirmation: true,
        successTitle: 'Approved',
        handler: async (_data, meta) => {
          const p = meta.persistence as PersistencePort;
          const ctx = meta.ctx as RequestContext;
          const rec = meta.record as Record<string, unknown>;
          await p.updateRecordOptimistic(ctx, 'orders', String(rec.id), Number(rec.version), { status: 'approved' });
          return { approved: rec.id };
        },
      },
    ],
    hydrateRecord: async (record, ctx, p) => {
      const itemsPage = await p.queryRecords(ctx, 'order_items', { perPage: 100 });
      const variantsPage = await p.queryRecords(ctx, 'variants', { perPage: 100 });
      const byItem: Record<string, Record<string, Record<string, unknown>>> = {};
      for (const v of variantsPage.rows) {
        const oi = String(v.order_item_id);
        byItem[oi] = byItem[oi] ?? {};
        byItem[oi]![String(v.id)] = v;
      }
      const keyed: Record<string, Record<string, unknown>> = {};
      for (const it of itemsPage.rows) {
        if (String(it.order_id) !== String(record.id)) continue;
        const itId = String(it.id);
        keyed[itId] = { ...it, variants: byItem[itId] ?? {} };
      }
      return { ...record, order_items: keyed };
    },
  };

  const products: ResourceDefinition = {
    slug: 'products',
    label: 'Product',
    pluralLabel: 'Products',
    table: 'products',
    navigationGroup: 'Catalog',
    searchableColumns: ['sku', 'name'],
    sortableColumns: ['id', 'sku', 'name', 'unit_price', 'status', 'sort_order'],
    allowedConstraints: ['status', 'unit_price', 'name'],
    relationManagers: [
      {
        name: 'tags',
        pivot_table: 'product_tags',
        parent_column: 'product_id',
        related_column: 'tag_id',
        related_resource: 'tags',
      },
    ],
    fields: [
      { name: 'sku', label: 'SKU', type: 'text', required: true },
      { name: 'name', label: 'Name', type: 'text', required: true },
      { name: 'unit_price', label: 'Unit Price', type: 'decimal', formatKind: 'currency' },
      { name: 'status', label: 'Status', type: 'select', options: { draft: 'Draft', active: 'Active', archived: 'Archived' } },
      { name: 'sort_order', label: 'Sort Order', type: 'text' },
    ],
    columns: [
      { name: 'sku', label: 'SKU', sortable: true, searchable: true },
      { name: 'name', label: 'Name', sortable: true, searchable: true },
      { name: 'unit_price', label: 'Price', formatKind: 'currency', sortable: true },
      { name: 'status', label: 'Status', sortable: true },
    ],
  };

  const tags: ResourceDefinition = {
    slug: 'tags',
    label: 'Tag',
    pluralLabel: 'Tags',
    table: 'tags',
    navigationGroup: 'Catalog',
    searchableColumns: ['slug', 'label'],
    sortableColumns: ['id', 'slug', 'label'],
    fields: [
      { name: 'slug', label: 'Slug', type: 'text', required: true },
      { name: 'label', label: 'Label', type: 'text', required: true },
    ],
    columns: [
      { name: 'slug', label: 'Slug', sortable: true, searchable: true },
      { name: 'label', label: 'Label', sortable: true, searchable: true },
    ],
  };

  const revenueWidget: WidgetDefinition = {
    id: 'revenue-stats',
    kind: 'stats',
    label: 'Revenue Stats',
    lazy: true,
    pollIntervalSeconds: 30,
    requiredCapabilities: ['persistence.operations.aggregates_and_counts'],
    canView: (c) => Boolean(c.principal?.roles.includes('admin')),
    dataProvider: async (c, p, fmt) => {
      const rel = p as unknown as { summarizeRecords?: (ctx: RequestContext, r: string, q: unknown, s: unknown[]) => Promise<Record<string, unknown>> };
      const sums = rel.summarizeRecords ? await rel.summarizeRecords(c, 'orders', {}, [{ column: 'total_amount', type: 'sum' }]) : { 'total_amount.sum': 0 };
      return {
        stats: {
          total_revenue: fmt.formatValue(Number(sums['total_amount.sum'] ?? 0), 'currency', c),
        },
      };
    },
  };

  return {
    id: 'admin',
    brandName: 'Panel Suite Admin',
    routePrefix: '/admin',
    resources: { customers, orders, products, tags },
    navigationGroups: ['CRM', 'Sales', 'Catalog'],
    pages: [{ slug: 'dashboard', label: 'Dashboard', sort: -100 }],
    widgets: [revenueWidget],
  };
}
