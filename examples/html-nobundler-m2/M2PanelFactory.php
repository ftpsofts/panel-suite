<?php

declare(strict_types=1);

namespace App\M2Shared;

use Illuminate\Database\Capsule\Manager as Capsule;
use Illuminate\Database\ConnectionInterface;
use PanelSuite\Core\Contracts\FixedClock;
use PanelSuite\Core\Contracts\SystemClock;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Schema\ColumnDefinition;
use PanelSuite\Core\Schema\FieldDefinition;
use PanelSuite\Core\Schema\Get;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\Core\Schema\ResourceDefinition;
use PanelSuite\Core\Schema\Set;
use PanelSuite\Laravel\Policy\MembershipPolicy;
use PanelSuite\Laravel\Storage\LocalStorageAdapter;
use PanelSuite\Persistence\Eloquent\EloquentPersistenceAdapter;
use PanelSuite\State\Database\DatabaseIdempotencyLedger;
use PanelSuite\State\Database\DatabaseOutboxStore;
use PanelSuite\State\Database\DatabaseStateStore;
use PanelSuite\State\Redis\RedisStateStore;

require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/SchemaBootstrapper.php';
require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/ReferenceDomainPanelFactory.php';

/**
 * Shared M2 Customer + Orders panel factory used identically by both
 * the no-bundler HTML server and the mixed-library React Vite server.
 */
final class M2PanelFactory
{
    public static function panelDefinition(bool|string $withMixedComponents = false): PanelDefinition
    {
        $preset = match ($withMixedComponents) {
            false, 'none', '' => null,
            true, 'react' => ['select' => 'mui:select', 'decimal' => 'mui:decimal', 'notes' => 'acme:notes', 'label' => 'React Mixed'],
            'vue' => ['select' => 'reka:select', 'decimal' => 'primevue:decimal', 'notes' => 'custom:notes', 'label' => 'Vue 3 Mixed'],
            'svelte' => ['select' => 'bits:select', 'decimal' => 'token:decimal', 'notes' => 'custom:notes', 'label' => 'Svelte 5 Mixed'],
            'angular' => ['select' => 'mat:select', 'decimal' => 'mat:decimal', 'notes' => 'custom:notes', 'label' => 'Angular 22 Mixed'],
            default => ['select' => 'mui:select', 'decimal' => 'mui:decimal', 'notes' => 'acme:notes', 'label' => 'React Mixed'],
        };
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
                        $set('notes', "Tax Region: {$prefix} (" . (string) ($get('name') ?: 'Draft') . ')');
                    },
                    component: $preset ? $preset['select'] : null,
                ),
                new FieldDefinition(
                    name: 'tax_id',
                    label: 'Tax ID',
                    type: 'text',
                    masked: true,
                ),
                new FieldDefinition(
                    name: 'credit_limit',
                    label: 'Credit Limit',
                    type: 'decimal',
                    required: true,
                    default: '0.00',
                    formatKind: 'currency',
                    component: $preset ? $preset['decimal'] : null,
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
                    component: $preset ? $preset['notes'] : null,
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
                    component: $preset ? $preset['select'] : null,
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
                    component: $preset ? $preset['select'] : null,
                ),
                new FieldDefinition(name: 'order_date', label: 'Order Date', type: 'date', required: true, default: '2026-12-22', formatKind: 'date'),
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
            brandName: $preset ? "Panel Suite ({$preset['label']})" : 'Panel Suite M2 (HTML No-Bundler)',
            routePrefix: '/panels/admin',
            schemaDefinitionVersion: '1.0.0',
            resources: [
                'customers' => $customers,
                'orders' => $orders,
            ],
        );
    }

    public static function connectSqlite(string $dbPath, string $repoRoot): ConnectionInterface
    {
        if ($dbPath !== ':memory:') {
            if (! is_dir(dirname($dbPath))) {
                mkdir(dirname($dbPath), 0775, true);
            }
            if (! file_exists($dbPath)) {
                touch($dbPath);
            }
        }
        $capsule = new Capsule;
        $capsule->addConnection([
            'driver' => 'sqlite',
            'database' => $dbPath,
            'prefix' => '',
            'foreign_key_constraints' => true,
        ]);
        $db = $capsule->getConnection();
        \App\PanelSuite\SchemaBootstrapper::migrateAndSeed($db, $repoRoot);

        return $db;
    }

    public static function dispatcher(ConnectionInterface $db, bool|string $withMixedComponents = false, bool $fixedClock = false): PanelDispatcher
    {
        $isM3 = getenv('PANEL_SUITE_PANEL') === 'm3';
        $panel = $isM3
            ? \App\PanelSuite\ReferenceDomainPanelFactory::panelDefinition()
            : self::panelDefinition($withMixedComponents);

        $redisPort = getenv('PANEL_SUITE_REDIS_PORT');
        $stateStore = (is_string($redisPort) && $redisPort !== '')
            ? new RedisStateStore('127.0.0.1', (int) $redisPort)
            : new DatabaseStateStore($db);

        $storage = null;
        if ($isM3) {
            $storageRoot = getenv('PANEL_SUITE_STORAGE_DIR') ?: (sys_get_temp_dir() . '/ps-m3-shared-storage');
            $storage = new LocalStorageAdapter($storageRoot . '/q', $storageRoot . '/d');
        }

        return new PanelDispatcher(
            panel: $panel,
            persistence: new EloquentPersistenceAdapter($db),
            stateStore: $stateStore,
            idempotency: new DatabaseIdempotencyLedger($db),
            policy: new MembershipPolicy($db),
            storage: $storage,
            outbox: $isM3 ? new DatabaseOutboxStore($db) : null,
        );
    }
}
