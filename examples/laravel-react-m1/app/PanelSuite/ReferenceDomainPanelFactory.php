<?php

declare(strict_types=1);

namespace App\PanelSuite;

use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\TableQuery;
use PanelSuite\Core\Formatting\DisplayFormatter;
use PanelSuite\Core\Schema\ActionDefinition;
use PanelSuite\Core\Schema\ColumnDefinition;
use PanelSuite\Core\Schema\FieldDefinition;
use PanelSuite\Core\Schema\Get;
use PanelSuite\Core\Schema\MutationJournal;
use PanelSuite\Core\Schema\PageDefinition;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\Core\Schema\ResourceDefinition;
use PanelSuite\Core\Schema\Set;
use PanelSuite\Core\Schema\WidgetDefinition;
use PanelSuite\Persistence\Eloquent\EloquentPersistenceAdapter;

/**
 * Full M3 Canonical Conformance Reference Domain Panel Definition (SCN-01 through SCN-15).
 */
final class ReferenceDomainPanelFactory
{
    public static function panelDefinition(): PanelDefinition
    {
        $customers = new ResourceDefinition(
            slug: 'customers',
            label: 'Customer',
            pluralLabel: 'Customers',
            table: 'customers',
            fields: [
                new FieldDefinition(name: 'name', label: 'Name', type: 'text', required: true),
                new FieldDefinition(name: 'email', label: 'Email', type: 'email', required: true),
                new FieldDefinition(
                    name: 'country_code',
                    label: 'Country',
                    type: 'select',
                    required: true,
                    live: true,
                    default: 'US',
                    options: ['US' => 'United States', 'CA' => 'Canada', 'DE' => 'Germany'],
                    afterStateUpdated: static function (mixed $state, Get $get, Set $set): void {
                        $prefix = match ($state) {
                            'CA' => 'CA-',
                            'DE' => 'DE-',
                            default => 'US-',
                        };
                        $set('notes', "Tax Prefix: {$prefix}", shouldCallUpdatedHooks: false);
                    },
                ),
                new FieldDefinition(name: 'tax_id', label: 'Tax ID', type: 'text', masked: true),
                new FieldDefinition(name: 'credit_limit', label: 'Credit Limit', type: 'decimal', required: true, default: '0.00', formatKind: 'currency'),
                new FieldDefinition(name: 'notes', label: 'Notes', type: 'textarea'),
            ],
            columns: [
                new ColumnDefinition(name: 'name', label: 'Name', sortable: true, searchable: true),
                new ColumnDefinition(name: 'email', label: 'Email', sortable: true, searchable: true),
                new ColumnDefinition(name: 'country_code', label: 'Country', sortable: true),
                new ColumnDefinition(name: 'tax_id', label: 'Tax ID', masked: true),
                new ColumnDefinition(name: 'credit_limit', label: 'Credit Limit', formatKind: 'currency', sortable: true),
            ],
            searchableColumns: ['name', 'email'],
            sortableColumns: ['id', 'name', 'email', 'country_code', 'credit_limit'],
            navigationGroup: 'CRM',
            softDeletes: true,
        );

        $orders = new ResourceDefinition(
            slug: 'orders',
            label: 'Order',
            pluralLabel: 'Orders',
            table: 'orders',
            fields: [
                new FieldDefinition(name: 'customer_id', label: 'Customer', type: 'select', required: true, optionsResource: 'customers', optionsLabelColumn: 'name'),
                new FieldDefinition(name: 'order_number', label: 'Order Number', type: 'text', required: true),
                new FieldDefinition(name: 'status', label: 'Status', type: 'select', required: true, default: 'draft', options: ['draft' => 'Draft', 'pending' => 'Pending', 'approved' => 'Approved', 'cancelled' => 'Cancelled']),
                new FieldDefinition(name: 'order_date', label: 'Order Date', type: 'date', required: true, default: '2026-12-22', formatKind: 'date'),
                new FieldDefinition(name: 'total_amount', label: 'Total Amount', type: 'decimal', writable: false, readonly: true, default: '0.0000', formatKind: 'currency'),
                new FieldDefinition(name: 'rich_notes_ast', label: 'Rich Notes', type: 'richtext'),
                new FieldDefinition(
                    name: 'order_items',
                    label: 'Line Items',
                    type: 'repeater',
                    dehydrated: false,
                    schema: [
                        new FieldDefinition(name: 'product_id', label: 'Product', type: 'text', default: 'p-1'),
                        new FieldDefinition(name: 'quantity', label: 'Qty', type: 'decimal', default: '1'),
                        new FieldDefinition(name: 'unit_price', label: 'Unit Price', type: 'decimal', default: '19.5000'),
                        new FieldDefinition(
                            name: 'variants',
                            label: 'Variants',
                            type: 'repeater',
                            schema: [
                                new FieldDefinition(name: 'attribute_key', label: 'Key', type: 'text', default: 'color'),
                                new FieldDefinition(name: 'attribute_value', label: 'Value', type: 'text', default: 'black'),
                            ],
                        ),
                    ],
                    ancestorMutate: static function (array $form, mixed $journal): array {
                        $sum = 0.0;
                        foreach (($form['order_items'] ?? []) as $itemKey => $item) {
                            if ($journal instanceof MutationJournal && $journal->isRemoved('form/order_items#' . $itemKey)) {
                                continue;
                            }
                            $sum += ((float) ($item['quantity'] ?? 0)) * ((float) ($item['unit_price'] ?? 0));
                        }
                        $form['total_amount'] = number_format($sum, 4, '.', '');

                        return $form;
                    },
                ),
            ],
            columns: [
                new ColumnDefinition(name: 'order_number', label: 'Order #', sortable: true, searchable: true),
                new ColumnDefinition(name: 'customer.name', label: 'Customer', sortable: true),
                new ColumnDefinition(name: 'status', label: 'Status', sortable: true),
                new ColumnDefinition(name: 'order_date', label: 'Order Date', formatKind: 'date', sortable: true),
                new ColumnDefinition(name: 'total_amount', label: 'Total', formatKind: 'currency', sortable: true),
            ],
            searchableColumns: ['order_number', 'status'],
            sortableColumns: ['id', 'order_number', 'customer.name', 'status', 'order_date', 'total_amount'],
            navigationGroup: 'Sales',
            softDeletes: true,
            bulkActions: [
                new ActionDefinition(
                    name: 'approve',
                    label: 'Approve',
                    ability: 'approve',
                    requiresConfirmation: true,
                    successTitle: 'Approved',
                    handler: static function (array $data, mixed $meta): array {
                        /** @var PersistencePort $p */
                        $p = $meta['persistence'];
                        /** @var RequestContext $ctx */
                        $ctx = $meta['ctx'];
                        $rec = $meta['record'];
                        $p->updateRecordOptimistic($ctx, 'orders', (string) $rec['id'], (int) $rec['version'], ['status' => 'approved']);

                        return ['approved' => $rec['id']];
                    },
                ),
            ],
            hydrateRecord: static function (array $record, RequestContext $ctx, PersistencePort $p): array {
                $itemsPage = $p->queryRecords($ctx, 'order_items', new TableQuery(perPage: 100));
                $variantsPage = $p->queryRecords($ctx, 'variants', new TableQuery(perPage: 100));
                $variantsByItem = [];
                foreach ($variantsPage->rows as $v) {
                    $variantsByItem[(string) $v['order_item_id']][(string) $v['id']] = $v;
                }
                $keyedItems = [];
                foreach ($itemsPage->rows as $it) {
                    if ((string) $it['order_id'] !== (string) $record['id']) {
                        continue;
                    }
                    $itId = (string) $it['id'];
                    $it['variants'] = $variantsByItem[$itId] ?? [];
                    $keyedItems[$itId] = $it;
                }
                $record['order_items'] = $keyedItems;

                return $record;
            },
            joinRelation: [
                'table' => 'customers',
                'local_key' => 'customer_id',
                'foreign_key' => 'id',
                'columns' => ['name' => 'customer_name'],
                'sort_map' => ['customer.name' => 'customers.name'],
            ],
        );

        $products = new ResourceDefinition(
            slug: 'products',
            label: 'Product',
            pluralLabel: 'Products',
            table: 'products',
            fields: [
                new FieldDefinition(name: 'sku', label: 'SKU', type: 'text', required: true),
                new FieldDefinition(name: 'name', label: 'Name', type: 'text', required: true),
                new FieldDefinition(name: 'unit_price', label: 'Unit Price', type: 'decimal', formatKind: 'currency'),
                new FieldDefinition(name: 'status', label: 'Status', type: 'select', options: ['draft' => 'Draft', 'active' => 'Active', 'archived' => 'Archived']),
                new FieldDefinition(name: 'sort_order', label: 'Sort Order', type: 'text'),
            ],
            columns: [
                new ColumnDefinition(name: 'sku', label: 'SKU', sortable: true, searchable: true),
                new ColumnDefinition(name: 'name', label: 'Name', sortable: true, searchable: true),
                new ColumnDefinition(name: 'unit_price', label: 'Price', formatKind: 'currency', sortable: true),
                new ColumnDefinition(name: 'status', label: 'Status', sortable: true),
            ],
            searchableColumns: ['sku', 'name'],
            sortableColumns: ['id', 'sku', 'name', 'unit_price', 'status', 'sort_order'],
            navigationGroup: 'Catalog',
            relationManagers: [
                [
                    'name' => 'tags',
                    'pivot_table' => 'product_tags',
                    'parent_column' => 'product_id',
                    'related_column' => 'tag_id',
                    'related_resource' => 'tags',
                ],
            ],
            allowedConstraints: ['status', 'unit_price', 'name'],
        );

        $tags = new ResourceDefinition(
            slug: 'tags',
            label: 'Tag',
            pluralLabel: 'Tags',
            table: 'tags',
            fields: [
                new FieldDefinition(name: 'slug', label: 'Slug', type: 'text', required: true),
                new FieldDefinition(name: 'label', label: 'Label', type: 'text', required: true),
            ],
            columns: [
                new ColumnDefinition(name: 'slug', label: 'Slug', sortable: true, searchable: true),
                new ColumnDefinition(name: 'label', label: 'Label', sortable: true, searchable: true),
            ],
            searchableColumns: ['slug', 'label'],
            sortableColumns: ['id', 'slug', 'label'],
            navigationGroup: 'Catalog',
        );

        $revenueWidget = new WidgetDefinition(
            id: 'revenue-stats',
            kind: 'stats',
            label: 'Revenue Stats',
            lazy: true,
            pollIntervalSeconds: 30,
            requiredCapabilities: ['persistence.operations.aggregates_and_counts'],
            canView: static fn (RequestContext $c): bool => in_array('admin', $c->principal?->roles ?? [], true),
            dataProvider: static function (RequestContext $c, PersistencePort $p, DisplayFormatter $fmt): array {
                $sums = $p instanceof EloquentPersistenceAdapter
                    ? $p->summarizeRecords($c, 'orders', new TableQuery(), [['column' => 'total_amount', 'type' => 'sum']])
                    : ['total_amount.sum' => 0];

                return [
                    'stats' => [
                        'total_revenue' => $fmt->formatValue((float) ($sums['total_amount.sum'] ?? 0), 'currency', $c),
                    ],
                ];
            },
        );

        return new PanelDefinition(
            id: 'admin',
            brandName: 'Panel Suite Admin',
            routePrefix: '/admin',
            resources: [
                'customers' => $customers,
                'orders' => $orders,
                'products' => $products,
                'tags' => $tags,
            ],
            navigationGroups: ['CRM', 'Sales', 'Catalog'],
            pages: [
                new PageDefinition(slug: 'dashboard', label: 'Dashboard', sort: -100),
            ],
            widgets: [$revenueWidget],
        );
    }
}
