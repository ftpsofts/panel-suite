<?php

declare(strict_types=1);

namespace App\PanelSuite;

use Illuminate\Database\ConnectionInterface;
use PanelSuite\Core\Contracts\ClockPort;
use PanelSuite\Core\Contracts\SystemClock;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Schema\ColumnDefinition;
use PanelSuite\Core\Schema\FieldDefinition;
use PanelSuite\Core\Schema\Get;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\Core\Schema\ResourceDefinition;
use PanelSuite\Core\Schema\Set;
use PanelSuite\Laravel\Http\PanelSuiteController;
use PanelSuite\Laravel\Http\RequestContextFactory;
use PanelSuite\Laravel\Policy\MembershipPolicy;
use PanelSuite\Persistence\Eloquent\EloquentPersistenceAdapter;
use PanelSuite\State\Database\DatabaseIdempotencyLedger;
use PanelSuite\State\Database\DatabaseStateStore;

final class DemoPanelFactory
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
                    options: [
                        'US' => 'United States',
                        'CA' => 'Canada',
                        'DE' => 'Germany',
                    ],
                    afterStateUpdated: static function (mixed $state, Get $get, Set $set): void {
                        $prefix = match ($state) {
                            'CA' => 'CA-',
                            'DE' => 'DE-',
                            default => 'US-',
                        };
                        // Programmatic Set does NOT trigger recursive hooks by default (ADR-0001)
                        $set('notes', "Tax Region: {$prefix} (" . (string) ($get('name') ?: 'Draft') . ')');
                    },
                ),
                new FieldDefinition(
                    name: 'tax_id',
                    label: 'Tax ID',
                    type: 'text',
                    masked: true,
                    formatKind: 'text',
                ),
                new FieldDefinition(
                    name: 'credit_limit',
                    label: 'Credit Limit',
                    type: 'decimal',
                    required: true,
                    default: '0.00',
                    formatKind: 'currency',
                ),
                new FieldDefinition(
                    name: 'notes',
                    label: 'Notes',
                    type: 'textarea',
                    visibleWhenAst: [
                        'op' => 'neq',
                        'field' => 'country_code',
                        'value' => '',
                    ],
                ),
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
            requiredCapabilities: [
                'persistence.operations.offset_pagination',
                'persistence.operations.case_insensitive_search',
                'persistence.transactions.acid_transactions',
                'persistence.transactions.optimistic_version_check',
            ],
        );

        $orders = new ResourceDefinition(
            slug: 'orders',
            label: 'Order',
            pluralLabel: 'Orders',
            table: 'orders',
            fields: [
                new FieldDefinition(
                    name: 'customer_id',
                    label: 'Customer',
                    type: 'select',
                    required: true,
                    optionsResource: 'customers',
                    optionsLabelColumn: 'name',
                ),
                new FieldDefinition(name: 'order_number', label: 'Order Number', type: 'text', required: true),
                new FieldDefinition(
                    name: 'status',
                    label: 'Status',
                    type: 'select',
                    required: true,
                    default: 'draft',
                    options: [
                        'draft' => 'Draft',
                        'pending' => 'Pending',
                        'approved' => 'Approved',
                        'cancelled' => 'Cancelled',
                    ],
                ),
                new FieldDefinition(name: 'order_date', label: 'Order Date', type: 'date', required: true, default: '2026-12-22', formatKind: 'date'),
                // Computed/server-owned total_amount: readonly prevents mass assignment (AC-03)
                new FieldDefinition(name: 'total_amount', label: 'Total Amount', type: 'decimal', writable: false, readonly: true, default: '0.0000', formatKind: 'currency'),
            ],
            columns: [
                new ColumnDefinition(name: 'order_number', label: 'Order #', sortable: true, searchable: true),
                new ColumnDefinition(name: 'status', label: 'Status', sortable: true),
                new ColumnDefinition(name: 'order_date', label: 'Order Date', formatKind: 'date', sortable: true),
                new ColumnDefinition(name: 'total_amount', label: 'Total', formatKind: 'currency', sortable: true),
            ],
            searchableColumns: ['order_number', 'status'],
            sortableColumns: ['id', 'order_number', 'status', 'order_date', 'total_amount'],
            requiredCapabilities: [
                'persistence.operations.offset_pagination',
                'persistence.transactions.acid_transactions',
            ],
            mutateBeforePersist: static function (array $data, mixed $ctx, string $mode): array {
                if ($mode === 'create') {
                    $data['total_amount'] = '0.0000';
                }

                return $data;
            },
        );

        return new PanelDefinition(
            id: 'admin',
            brandName: 'Panel Suite M1',
            routePrefix: '/panels/admin',
            schemaDefinitionVersion: '1.0.0',
            resources: [
                'customers' => $customers,
                'orders' => $orders,
            ],
        );
    }

    public static function controller(
        ConnectionInterface $db,
        string $runtimeId = 'php-fpm',
        ?ClockPort $clock = null,
    ): PanelSuiteController {
        $clock ??= new SystemClock;
        $persistence = new EloquentPersistenceAdapter($db);
        $stateStore = new DatabaseStateStore($db);
        $idempotency = new DatabaseIdempotencyLedger($db);
        $policy = new MembershipPolicy($db);
        $dispatcher = new PanelDispatcher(
            panel: self::panelDefinition(),
            persistence: $persistence,
            stateStore: $stateStore,
            idempotency: $idempotency,
            policy: $policy,
        );

        return new PanelSuiteController(
            dispatcher: $dispatcher,
            contextFactory: new RequestContextFactory($db, $clock),
            persistence: $persistence,
            stateStore: $stateStore,
            runtimeId: $runtimeId,
        );
    }
}
