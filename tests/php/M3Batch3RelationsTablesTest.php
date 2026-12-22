<?php

declare(strict_types=1);

namespace PanelSuite\Tests;

use App\PanelSuite\SchemaBootstrapper;
use Illuminate\Database\Capsule\Manager as Capsule;
use Illuminate\Database\ConnectionInterface;
use PanelSuite\Core\Contracts\FixedClock;
use PanelSuite\Core\Contracts\PersistenceCapabilities;
use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\TablePage;
use PanelSuite\Core\Contracts\TableQuery;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Core\Schema\ColumnDefinition;
use PanelSuite\Core\Schema\FieldDefinition;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\Core\Schema\ResourceDefinition;
use PanelSuite\Laravel\Policy\MembershipPolicy;
use PanelSuite\Persistence\Eloquent\EloquentPersistenceAdapter;
use PanelSuite\State\Database\DatabaseIdempotencyLedger;
use PanelSuite\State\Database\DatabaseStateStore;
use PHPUnit\Framework\TestCase;

require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/SchemaBootstrapper.php';

final class M3Batch3RelationsTablesTest extends TestCase
{
    private ConnectionInterface $db;
    private FixedClock $clock;
    private EloquentPersistenceAdapter $persistence;
    private DatabaseStateStore $stateStore;
    private DatabaseIdempotencyLedger $idempotency;
    private MembershipPolicy $policy;

    protected function setUp(): void
    {
        parent::setUp();
        $capsule = new Capsule;
        $capsule->addConnection([
            'driver' => 'sqlite',
            'database' => ':memory:',
            'prefix' => '',
            'foreign_key_constraints' => true,
        ]);
        $this->db = $capsule->getConnection();
        SchemaBootstrapper::migrateAndSeed($this->db, dirname(__DIR__, 2));

        $this->clock = new FixedClock('2026-12-22T12:00:00Z');
        $this->persistence = new EloquentPersistenceAdapter($this->db);
        $this->stateStore = new DatabaseStateStore($this->db);
        $this->idempotency = new DatabaseIdempotencyLedger($this->db);
        $this->policy = new MembershipPolicy($this->db);
    }

    public function test_scn04_scn09_scn10_joins_query_builder_pivot_soft_deletes_and_summaries(): void
    {
        $orders = new ResourceDefinition(
            slug: 'orders',
            label: 'Order',
            pluralLabel: 'Orders',
            table: 'orders',
            fields: [
                new FieldDefinition(name: 'customer_id', label: 'Customer', type: 'text', required: true),
                new FieldDefinition(name: 'order_number', label: 'Order #', type: 'text', required: true),
                new FieldDefinition(name: 'status', label: 'Status', type: 'text', required: true),
                new FieldDefinition(name: 'order_date', label: 'Order Date', type: 'date', formatKind: 'date'),
                new FieldDefinition(name: 'total_amount', label: 'Total', type: 'decimal', formatKind: 'currency'),
            ],
            columns: [
                new ColumnDefinition(name: 'order_number', label: 'Order #', sortable: true),
                new ColumnDefinition(name: 'customer.name', label: 'Customer', sortable: true),
                new ColumnDefinition(name: 'order_date', label: 'Order Date', formatKind: 'date', sortable: true),
                new ColumnDefinition(name: 'total_amount', label: 'Total', formatKind: 'currency', sortable: true),
            ],
            sortableColumns: ['id', 'order_number', 'customer.name', 'order_date', 'total_amount'],
            softDeletes: true,
            summaries: [
                ['column' => 'total_amount', 'type' => 'sum'],
                ['column' => 'total_amount', 'type' => 'count'],
            ],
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
                new FieldDefinition(name: 'unit_price', label: 'Price', type: 'decimal', formatKind: 'currency'),
                new FieldDefinition(name: 'status', label: 'Status', type: 'text'),
                new FieldDefinition(name: 'sort_order', label: 'Sort', type: 'text'),
            ],
            columns: [
                new ColumnDefinition(name: 'sku', label: 'SKU', sortable: true),
                new ColumnDefinition(name: 'name', label: 'Name', sortable: true),
                new ColumnDefinition(name: 'unit_price', label: 'Price', formatKind: 'currency', sortable: true),
                new ColumnDefinition(name: 'status', label: 'Status', sortable: true),
            ],
            sortableColumns: ['id', 'sku', 'name', 'unit_price', 'status', 'sort_order'],
            allowedConstraints: ['status', 'unit_price', 'name'],
            relationManagers: [
                [
                    'name' => 'tags',
                    'pivot_table' => 'product_tags',
                    'parent_column' => 'product_id',
                    'related_column' => 'tag_id',
                    'related_resource' => 'tags',
                ],
            ],
        );

        $panel = new PanelDefinition(
            id: 'admin',
            brandName: 'Acme',
            resources: ['orders' => $orders, 'products' => $products],
        );
        $dispatcher = new PanelDispatcher(
            panel: $panel,
            persistence: $this->persistence,
            stateStore: $this->stateStore,
            idempotency: $this->idempotency,
            policy: $this->policy,
        );

        $viewerCtx = new RequestContext(
            correlationId: 'corr-b3-v',
            panelId: 'admin',
            principal: new Principal('u-viewer', 'panel', 'users', ['viewer']),
            sessionId: 'sess-v',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: $this->clock,
        );
        $adminCtx = new RequestContext(
            correlationId: 'corr-b3-a',
            panelId: 'admin',
            principal: new Principal('u-admin', 'panel', 'users', ['admin']),
            sessionId: 'sess-a',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: $this->clock,
        );

        // SCN-04: Order list join sort by customer.name + Mar 8, 2026 + $119.48 + summaries
        $oBoot = $dispatcher->bootstrap($viewerCtx, 'orders.list', requestedInstanceId: 'inst-scn04-acme-view');
        $oQuery = $dispatcher->dispatch($viewerCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-scn04-1',
            'panel_id' => 'admin',
            'instance_id' => 'inst-scn04-acme-view',
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'table.query',
            'target_id' => 'orders/table',
            'payload' => ['sort' => 'customer.name', 'direction' => 'asc', 'group_by' => 'status', 'visible_columns' => ['order_number', 'customer.name']],
        ]);
        self::assertSame(2, $oQuery['revision']);
        $oResync = $dispatcher->dispatch($viewerCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-scn04-resync',
            'panel_id' => 'admin',
            'instance_id' => 'inst-scn04-acme-view',
            'schema_definition_version' => '1.0.0',
            'base_revision' => 2,
            'operation' => 'resync',
            'target_id' => 'orders/table',
            'payload' => [],
        ]);
        $tSnap = $oResync['snapshot']['table'];
        self::assertCount(1, $tSnap['rows']);
        self::assertSame('Mar 8, 2026', $tSnap['rows'][0]['cells']['order_date']['display']);
        self::assertSame('$119.48', $tSnap['rows'][0]['cells']['total_amount']['display']);
        self::assertSame('Alex Rivera', $tSnap['rows'][0]['cells']['customer.name']['display']);
        self::assertEquals(119.48, $tSnap['summaries']['total_amount.sum']);
        self::assertArrayHasKey('pending', $tSnap['groups']);
        self::assertSame(['order_number', 'customer.name'], $tSnap['visible_columns']);

        // SCN-09: QueryBuilder AST on products
        $pBoot = $dispatcher->bootstrap($viewerCtx, 'products.list', requestedInstanceId: 'inst-scn09-acme-view');
        $dispatcher->dispatch($viewerCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-scn09-1',
            'panel_id' => 'admin',
            'instance_id' => 'inst-scn09-acme-view',
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'table.query',
            'target_id' => 'products/table',
            'payload' => [
                'query_builder' => [
                    'combinator' => 'and',
                    'rules' => [
                        ['constraint' => 'status', 'operator' => 'equals', 'value' => 'active'],
                        ['constraint' => 'unit_price', 'operator' => 'gte', 'value' => '20.00'],
                    ],
                ],
                'sort' => 'sort_order',
                'direction' => 'asc',
            ],
        ]);
        $pResync = $dispatcher->dispatch($viewerCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-scn09-resync',
            'panel_id' => 'admin',
            'instance_id' => 'inst-scn09-acme-view',
            'schema_definition_version' => '1.0.0',
            'base_revision' => 2,
            'operation' => 'resync',
            'target_id' => 'products/table',
            'payload' => [],
        ]);
        self::assertCount(1, $pResync['snapshot']['table']['rows']);
        self::assertSame('p-1', $pResync['snapshot']['table']['rows'][0]['id']);

        // SCN-10: Attach tag-2, detach tag-1, verify tag-3 (t-beta) excluded & rejected
        $pEdit = $dispatcher->bootstrap($adminCtx, 'products.edit', recordId: 'p-1', requestedInstanceId: 'inst-scn10-acme-adm');
        $unattachedIds = array_column($pEdit['snapshot']['relations']['tags']['unattached'], 'id');
        self::assertSame(['tag-2'], $unattachedIds); // tag-3 from t-beta strictly excluded

        $attRes = $dispatcher->dispatch($adminCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-scn10-1',
            'panel_id' => 'admin',
            'instance_id' => 'inst-scn10-acme-adm',
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'action.call',
            'target_id' => 'relations/tags/actions/attach',
            'idempotency_key' => 'idem-scn10-attach-1',
            'payload' => ['record_id' => 'tag-2', 'pivot' => ['sort_order' => 2]],
        ]);
        self::assertSame('Attached', $attRes['effects'][0]['payload']['title']);

        $detRes = $dispatcher->dispatch($adminCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-scn10-2',
            'panel_id' => 'admin',
            'instance_id' => 'inst-scn10-acme-adm',
            'schema_definition_version' => '1.0.0',
            'base_revision' => 2,
            'operation' => 'action.call',
            'target_id' => 'relations/tags/actions/detach',
            'idempotency_key' => 'idem-scn10-detach-1',
            'payload' => ['record_id' => 'tag-1'],
        ]);
        self::assertSame('Detached', $detRes['effects'][0]['payload']['title']);

        $attachedRows = $this->persistence->queryAttachedPivot($adminCtx, 'product_tags', 'product_id', 'p-1', 'tag_id', 'tags');
        self::assertSame(['tag-2'], array_column($attachedRows, 'id'));

        // Table reorder on products
        $pAdmList = $dispatcher->bootstrap($adminCtx, 'products.list');
        $dispatcher->dispatch($adminCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-reorder',
            'panel_id' => 'admin',
            'instance_id' => $pAdmList['instance_id'],
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'table.reorder',
            'target_id' => 'products/table',
            'payload' => ['ordered_ids' => ['p-2', 'p-1']],
        ]);
        $p2 = $this->persistence->findScopedRecord($adminCtx, 'products', 'p-2');
        self::assertSame(1, (int) $p2['sort_order']);

        // Soft-delete -> restore -> replicate -> forceDelete on orders (replicate with unique order_number)
        $oAdmList = $dispatcher->bootstrap($adminCtx, 'orders.list');
        $rep = $dispatcher->dispatch($adminCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-rep',
            'panel_id' => 'admin',
            'instance_id' => $oAdmList['instance_id'],
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'action.call',
            'target_id' => 'table/rows/replicate#o-1',
            'idempotency_key' => 'idem-rep-1',
            'payload' => ['overrides' => ['order_number' => 'ORD-1001-COPY']],
        ]);
        $copiedId = (string) $rep['effects'][0]['payload']['record_id'];

        $dispatcher->dispatch($adminCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-softdel',
            'panel_id' => 'admin',
            'instance_id' => $oAdmList['instance_id'],
            'schema_definition_version' => '1.0.0',
            'base_revision' => 2,
            'operation' => 'action.call',
            'target_id' => "table/rows/delete#{$copiedId}",
            'idempotency_key' => 'idem-softdel-1',
            'payload' => [],
        ]);
        self::assertNull($this->persistence->findScopedRecord($adminCtx, 'orders', $copiedId));

        $dispatcher->dispatch($adminCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-restore',
            'panel_id' => 'admin',
            'instance_id' => $oAdmList['instance_id'],
            'schema_definition_version' => '1.0.0',
            'base_revision' => 3,
            'operation' => 'action.call',
            'target_id' => "table/rows/restore#{$copiedId}",
            'idempotency_key' => 'idem-restore-1',
            'payload' => [],
        ]);
        self::assertNotNull($this->persistence->findScopedRecord($adminCtx, 'orders', $copiedId));

        $dispatcher->dispatch($adminCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-forcedel',
            'panel_id' => 'admin',
            'instance_id' => $oAdmList['instance_id'],
            'schema_definition_version' => '1.0.0',
            'base_revision' => 4,
            'operation' => 'action.call',
            'target_id' => "table/rows/force_delete#{$copiedId}",
            'idempotency_key' => 'idem-forcedel-1',
            'payload' => [],
        ]);
        self::assertNull($this->persistence->findScopedRecordIncludingTrashed($adminCtx, 'orders', $copiedId));
    }

    public function test_flt06_flat_limited_boot_rejects_relation_aggregates(): void
    {
        $flatAdapter = new class implements PersistencePort {
            public function capabilities(): PersistenceCapabilities
            {
                return new PersistenceCapabilities(
                    adapterId: 'flat-limited-test',
                    adapterVersion: '0.1.0',
                    tier: 'flat-limited',
                    operations: [
                        'joins' => false,
                        'nested_relation_predicates' => false,
                        'relation_aggregates' => false,
                        'offset_pagination' => true,
                    ],
                    transactions: ['acid_transactions' => false, 'optimistic_version_check' => false],
                );
            }

            public function queryRecords(RequestContext $ctx, string $resource, TableQuery $query): TablePage
            {
                return new TablePage([], 0, 1, 15);
            }

            public function findScopedRecord(RequestContext $ctx, string $resource, string $id): ?array { return null; }

            public function createRecord(RequestContext $ctx, string $resource, array $data): array { return $data; }

            public function updateRecordOptimistic(RequestContext $ctx, string $resource, string $id, int $expectedVersion, array $data): ?array { return null; }

            public function deleteRecord(RequestContext $ctx, string $resource, string $id): bool { return false; }

            public function existsScoped(RequestContext $ctx, string $resource, string $id): bool { return false; }

            public function transaction(callable $fn): mixed { return $fn(); }

            public function healthCheck(): bool { return true; }
        };

        $orders = new ResourceDefinition(
            slug: 'orders',
            label: 'Order',
            pluralLabel: 'Orders',
            table: 'orders',
            fields: [],
            columns: [],
            requiredCapabilities: ['persistence.operations.relation_aggregates'],
        );

        try {
            new PanelDispatcher(
                panel: new PanelDefinition(id: 'admin', brandName: 'Test', resources: ['orders' => $orders]),
                persistence: $flatAdapter,
                stateStore: $this->stateStore,
                idempotency: $this->idempotency,
                policy: $this->policy,
            );
            self::fail('Expected boot failure with CAPABILITY_UNSUPPORTED.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::CAPABILITY_UNSUPPORTED, $e->errorCode);
            self::assertStringContainsString('orders', $e->getMessage());
            self::assertStringContainsString('relation_aggregates', $e->getMessage());
        }
    }
}
