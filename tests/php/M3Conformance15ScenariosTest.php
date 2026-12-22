<?php

declare(strict_types=1);

namespace PanelSuite\Tests;

use App\PanelSuite\ReferenceDomainPanelFactory;
use App\PanelSuite\SchemaBootstrapper;
use Illuminate\Database\Capsule\Manager as Capsule;
use Illuminate\Database\ConnectionInterface;
use PanelSuite\Core\Contracts\FixedClock;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Laravel\Policy\MembershipPolicy;
use PanelSuite\Laravel\Storage\LocalStorageAdapter;
use PanelSuite\Persistence\Eloquent\EloquentPersistenceAdapter;
use PanelSuite\State\Database\DatabaseIdempotencyLedger;
use PanelSuite\State\Database\DatabaseOutboxStore;
use PanelSuite\State\Database\DatabaseStateStore;
use PHPUnit\Framework\TestCase;

require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/ReferenceDomainPanelFactory.php';
require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/SchemaBootstrapper.php';

/**
 * Executes all 15 scenarios from protocol/conformance/scenarios/15-core-scenarios.json
 * end-to-end against real SQLite DB, real persistence/policy/outbox/storage adapters.
 */
final class M3Conformance15ScenariosTest extends TestCase
{
    private ConnectionInterface $db;
    private FixedClock $clock;
    private PanelDispatcher $dispatcher;
    private DatabaseOutboxStore $outbox;
    private string $tmpDir;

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

        $this->tmpDir = sys_get_temp_dir() . '/ps-scn15-' . bin2hex(random_bytes(4));
        $this->clock = new FixedClock('2026-12-22T12:00:00Z');
        $this->outbox = new DatabaseOutboxStore($this->db);

        $this->dispatcher = new PanelDispatcher(
            panel: ReferenceDomainPanelFactory::panelDefinition(),
            persistence: new EloquentPersistenceAdapter($this->db),
            stateStore: new DatabaseStateStore($this->db),
            idempotency: new DatabaseIdempotencyLedger($this->db),
            policy: new MembershipPolicy($this->db),
            storage: new LocalStorageAdapter($this->tmpDir . '/q', $this->tmpDir . '/d'),
            outbox: $this->outbox,
        );
    }

    protected function tearDown(): void
    {
        if (is_dir($this->tmpDir)) {
            $it = new \RecursiveIteratorIterator(
                new \RecursiveDirectoryIterator($this->tmpDir, \FilesystemIterator::SKIP_DOTS),
                \RecursiveIteratorIterator::CHILD_FIRST,
            );
            foreach ($it as $item) {
                $item->isDir() ? @rmdir($item->getPathname()) : @unlink($item->getPathname());
            }
            @rmdir($this->tmpDir);
        }
        parent::tearDown();
    }

    private function ctx(string $actor, string $tenantId, string $role): RequestContext
    {
        $slug = $tenantId === 't-beta' ? 'beta-south' : 'acme-north';
        $name = $tenantId === 't-beta' ? 'Beta South' : 'Acme Corp';

        return new RequestContext(
            correlationId: 'corr-' . $actor . '-' . $tenantId,
            panelId: 'admin',
            principal: new Principal($actor, 'panel', 'users', [$role]),
            sessionId: 'sess-' . $actor,
            tenant: new TenantContext($tenantId, $slug, $name),
            clock: $this->clock,
        );
    }

    public function test_all_15_core_scenarios_conform_to_oracle_specification(): void
    {
        $acmeViewer = $this->ctx('u-viewer', 't-acme', 'viewer');
        $acmeMgr = $this->ctx('u-manager', 't-acme', 'manager');
        $acmeAdmin = $this->ctx('u-admin', 't-acme', 'admin');

        // SCN-01: Customer List with Tenant Scoping, Search, and Masked Field Omission
        $s1Boot = $this->dispatcher->bootstrap($acmeViewer, 'customers.list');
        $this->dispatcher->dispatch($acmeViewer, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn01-1', 'panel_id' => 'admin',
            'instance_id' => $s1Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'table.query', 'target_id' => 'customers/table',
            'payload' => ['search' => 'Alex Rivera', 'sort' => 'name', 'direction' => 'asc', 'page' => 1, 'per_page' => 10],
        ]);
        $s1Snap = $this->dispatcher->dispatch($acmeViewer, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn01-r', 'panel_id' => 'admin',
            'instance_id' => $s1Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 2,
            'operation' => 'resync', 'target_id' => 'customers/table', 'payload' => [],
        ])['snapshot'];
        self::assertCount(1, $s1Snap['table']['rows']);
        self::assertSame('c-1', $s1Snap['table']['rows'][0]['id']);
        self::assertArrayNotHasKey('raw', $s1Snap['table']['rows'][0]['cells']['tax_id']);
        self::assertSame('$1,234.57', $s1Snap['table']['rows'][0]['cells']['credit_limit']['display']);

        // SCN-02: Customer Create with Reactive Country Hook + Outbox
        $s2Boot = $this->dispatcher->bootstrap($acmeMgr, 'customers.create');
        $s2Upd = $this->dispatcher->dispatch($acmeMgr, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn02-1', 'panel_id' => 'admin',
            'instance_id' => $s2Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'field.update', 'target_id' => 'form/country_code', 'edit_seq' => 1,
            'payload' => ['value' => 'CA'],
        ]);
        self::assertSame('form/notes', $s2Upd['server_mutations'][0]['path']);
        $s2Create = $this->dispatcher->dispatch($acmeMgr, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn02-2', 'panel_id' => 'admin',
            'instance_id' => $s2Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 2,
            'operation' => 'action.call', 'target_id' => 'page/actions/create', 'idempotency_key' => 'idem-scn02-create-1',
            'payload' => ['data' => ['name' => 'Nadia Okafor', 'email' => 'nadia@example.test', 'country_code' => 'CA', 'credit_limit' => '500.00']],
        ]);
        self::assertSame('redirect', $s2Create['effects'][1]['type']);
        self::assertSame('customers.edit', $s2Create['effects'][1]['payload']['route_id']);
        self::assertNotEmpty($this->outbox->pending('t-acme'));

        // SCN-03: Customer Edit Optimistic Version + Stale Revision Conflict
        $s3Boot = $this->dispatcher->bootstrap($acmeAdmin, 'customers.edit', recordId: 'c-1');
        try {
            $this->dispatcher->dispatch($acmeAdmin, [
                'protocol_version' => '1.0.0', 'request_id' => 'req-scn03-stale', 'panel_id' => 'admin',
                'instance_id' => $s3Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 999,
                'operation' => 'action.call', 'target_id' => 'page/actions/save', 'idempotency_key' => 'idem-scn03-save-stale',
                'payload' => ['data' => ['name' => 'Alex Rivera Jr']],
            ]);
            self::fail('Expected REVISION_CONFLICT.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::REVISION_CONFLICT, $e->errorCode);
        }
        $this->dispatcher->dispatch($acmeAdmin, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn03-valid', 'panel_id' => 'admin',
            'instance_id' => $s3Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'action.call', 'target_id' => 'page/actions/save', 'idempotency_key' => 'idem-scn03-save-1',
            'payload' => ['data' => ['name' => 'Alex Rivera Jr']],
        ]);
        self::assertSame(2, (int) ((array) $this->db->table('customers')->where('id', '=', 'c-1')->first())['version']);

        // SCN-04: Order List Join Sort + Mar 8, 2026 + $119.48
        $s4Boot = $this->dispatcher->bootstrap($acmeViewer, 'orders.list');
        $this->dispatcher->dispatch($acmeViewer, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn04-1', 'panel_id' => 'admin',
            'instance_id' => $s4Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'table.query', 'target_id' => 'orders/table',
            'payload' => ['sort' => 'customer.name', 'direction' => 'asc', 'page' => 1, 'per_page' => 25],
        ]);
        $s4Snap = $this->dispatcher->dispatch($acmeViewer, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn04-r', 'panel_id' => 'admin',
            'instance_id' => $s4Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 2,
            'operation' => 'resync', 'target_id' => 'orders/table', 'payload' => [],
        ])['snapshot'];
        self::assertSame('Mar 8, 2026', $s4Snap['table']['rows'][0]['cells']['order_date']['display']);
        self::assertSame('$119.48', $s4Snap['table']['rows'][0]['cells']['total_amount']['display']);

        // SCN-05: Order Create rejects cross-tenant customer c-3
        $s5Boot = $this->dispatcher->bootstrap($acmeMgr, 'orders.create');
        $s5Res = $this->dispatcher->dispatch($acmeMgr, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn05-1', 'panel_id' => 'admin',
            'instance_id' => $s5Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'action.call', 'target_id' => 'page/actions/create', 'idempotency_key' => 'idem-scn05-create-1',
            'payload' => ['data' => ['customer_id' => 'c-3', 'order_number' => 'ORD-1002', 'status' => 'draft', 'order_date' => '2026-12-22']],
        ]);
        self::assertArrayHasKey('data.customer_id', $s5Res['validation_errors']);

        // SCN-06: Order Edit blocks tenant_id & total_amount mass assignment
        $s6Boot = $this->dispatcher->bootstrap($acmeMgr, 'orders.edit', recordId: 'o-1');
        $this->dispatcher->dispatch($acmeMgr, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn06-1', 'panel_id' => 'admin',
            'instance_id' => $s6Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'action.call', 'target_id' => 'page/actions/save', 'idempotency_key' => 'idem-scn06-save-1',
            'payload' => ['data' => ['status' => 'pending', 'tenant_id' => 't-beta', 'total_amount' => '0.01']],
        ]);
        $o1After = (array) $this->db->table('orders')->where('id', '=', 'o-1')->first();
        self::assertSame('t-acme', $o1After['tenant_id']);
        self::assertSame(119.48, (float) $o1After['total_amount']);

        // SCN-07: Order View canonical display formatting
        $s7Boot = $this->dispatcher->bootstrap($acmeViewer, 'orders.view', recordId: 'o-1');
        $s7TotalNode = array_values(array_filter($s7Boot['snapshot']['schema'], static fn (array $n): bool => $n['name'] === 'total_amount'))[0];
        self::assertSame('$119.48', $s7TotalNode['formatted']['display']);

        // SCN-08: Nested Repeater Reorder, Add, Delete & Ancestor Total Mutation ($99.98)
        $s8Boot = $this->dispatcher->bootstrap($acmeMgr, 'orders.edit', recordId: 'o-1');
        $this->dispatcher->dispatch($acmeMgr, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn08-1', 'panel_id' => 'admin',
            'instance_id' => $s8Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'repeater.reorder', 'target_id' => 'form/order_items#oi-1/variants',
            'payload' => ['ordered_keys' => ['v-2', 'v-1']],
        ]);
        $this->dispatcher->dispatch($acmeMgr, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn08-2', 'panel_id' => 'admin',
            'instance_id' => $s8Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 2,
            'operation' => 'repeater.add', 'target_id' => 'form/order_items#oi-1/variants', 'payload' => [],
        ]);
        $this->dispatcher->dispatch($acmeMgr, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn08-3', 'panel_id' => 'admin',
            'instance_id' => $s8Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 3,
            'operation' => 'repeater.delete', 'target_id' => 'form/order_items', 'payload' => ['item_id' => 'oi-2'],
        ]);
        $s8Snap = $this->dispatcher->dispatch($acmeMgr, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn08-r', 'panel_id' => 'admin',
            'instance_id' => $s8Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 4,
            'operation' => 'resync', 'target_id' => 'form', 'payload' => [],
        ])['snapshot'];
        self::assertSame('99.9800', $s8Snap['fields']['form/total_amount']);

        // SCN-09: Product List QueryBuilder AST
        $s9Boot = $this->dispatcher->bootstrap($acmeViewer, 'products.list');
        $this->dispatcher->dispatch($acmeViewer, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn09-1', 'panel_id' => 'admin',
            'instance_id' => $s9Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'table.query', 'target_id' => 'products/table',
            'payload' => [
                'query_builder' => ['combinator' => 'and', 'rules' => [['constraint' => 'status', 'operator' => 'equals', 'value' => 'active'], ['constraint' => 'unit_price', 'operator' => 'gte', 'value' => '20.00']]],
                'sort' => 'sort_order', 'direction' => 'asc',
            ],
        ]);
        $s9Snap = $this->dispatcher->dispatch($acmeViewer, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn09-r', 'panel_id' => 'admin',
            'instance_id' => $s9Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 2,
            'operation' => 'resync', 'target_id' => 'products/table', 'payload' => [],
        ])['snapshot'];
        self::assertCount(1, $s9Snap['table']['rows']);
        self::assertSame('p-1', $s9Snap['table']['rows'][0]['id']);

        // SCN-10: Product Tag Attach & Detach
        $s10Boot = $this->dispatcher->bootstrap($acmeMgr, 'products.edit', recordId: 'p-1');
        $this->dispatcher->dispatch($acmeMgr, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn10-1', 'panel_id' => 'admin',
            'instance_id' => $s10Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'action.call', 'target_id' => 'relations/tags/actions/attach', 'idempotency_key' => 'idem-scn10-attach-1',
            'payload' => ['record_id' => 'tag-2', 'pivot' => ['sort_order' => 2]],
        ]);
        $this->dispatcher->dispatch($acmeMgr, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn10-2', 'panel_id' => 'admin',
            'instance_id' => $s10Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 2,
            'operation' => 'action.call', 'target_id' => 'relations/tags/actions/detach', 'idempotency_key' => 'idem-scn10-detach-1',
            'payload' => ['record_id' => 'tag-1'],
        ]);
        $ptRows = $this->db->table('product_tags')->where('product_id', '=', 'p-1')->pluck('tag_id')->all();
        self::assertSame(['tag-2'], $ptRows);

        // SCN-11: Bulk Order Action with Per-Record Auth
        $s11Boot = $this->dispatcher->bootstrap($acmeMgr, 'orders.list');
        $s11Res = $this->dispatcher->dispatch($acmeMgr, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn11-1', 'panel_id' => 'admin',
            'instance_id' => $s11Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'action.call', 'target_id' => 'orders/table/bulk/approve', 'idempotency_key' => 'idem-scn11-bulk-1',
            'payload' => ['selected_ids' => ['o-1', 'o-2']],
        ]);
        self::assertSame('Approved 1 of 2 selected records', $s11Res['effects'][0]['payload']['title']);

        // SCN-12: Dashboard Stats Widget
        $s12Boot = $this->dispatcher->bootstrap($acmeAdmin, 'dashboard/widgets/revenue-stats');
        self::assertSame('$119.48', $s12Boot['snapshot']['widget']['data']['stats']['total_revenue']['display']);

        // SCN-13: Global Search Tenant Scoped
        $s13Boot = $this->dispatcher->bootstrap($acmeAdmin, 'dashboard');
        $s13Res = $this->dispatcher->dispatch($acmeAdmin, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn13-1', 'panel_id' => 'admin',
            'instance_id' => $s13Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'search.query', 'target_id' => 'panel/global-search',
            'payload' => ['query' => 'Alex Rivera', 'limit_per_resource' => 5],
        ]);
        self::assertSame(['c-1'], array_column($s13Res['effects'][0]['payload']['results']['customers'], 'id'));

        // SCN-14: Upload Grant + Cross-Tenant Attachment Rejection
        $s14Boot = $this->dispatcher->bootstrap($acmeAdmin, 'orders.edit', recordId: 'o-1');
        $s14Grant = $this->dispatcher->dispatch($acmeAdmin, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn14-1', 'panel_id' => 'admin',
            'instance_id' => $s14Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'upload.grant', 'target_id' => 'form/rich_notes_ast', 'idempotency_key' => 'idem-scn14-grant-1',
            'payload' => ['filename' => '../../evil.svg', 'declared_size' => 512, 'declared_mime' => 'image/png'],
        ]);
        self::assertStringNotContainsString('..', $s14Grant['effects'][0]['payload']['grant']['object_key']);
        $s14Save = $this->dispatcher->dispatch($acmeAdmin, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn14-2', 'panel_id' => 'admin',
            'instance_id' => $s14Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 2,
            'operation' => 'action.call', 'target_id' => 'page/actions/save', 'idempotency_key' => 'idem-scn14-save-1',
            'payload' => ['data' => ['rich_notes_ast' => ['type' => 'doc', 'content' => [['type' => 'attachmentImage', 'attrs' => ['attachment_id' => 'att-2']]]]]],
        ]);
        self::assertSame(['Referenced attachment is unauthorized.'], $s14Save['validation_errors']['data.rich_notes_ast']);

        // SCN-15: Tenant Switch & Old Instance Denial
        $s15Boot = $this->dispatcher->bootstrap($acmeAdmin, 'dashboard');
        $s15Switch = $this->dispatcher->dispatch($acmeAdmin, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-scn15-1', 'panel_id' => 'admin',
            'instance_id' => $s15Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'action.call', 'target_id' => 'panel/tenant-menu/switch', 'idempotency_key' => 'idem-scn15-switch-1',
            'payload' => ['target_tenant_slug' => 'beta-south'],
        ]);
        self::assertSame('/admin/team/beta-south', $s15Switch['effects'][0]['payload']['url']);
        try {
            $this->dispatcher->dispatch($acmeAdmin, [
                'protocol_version' => '1.0.0', 'request_id' => 'req-scn15-2', 'panel_id' => 'admin',
                'instance_id' => $s15Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 2,
                'operation' => 'table.query', 'target_id' => 'customers/table', 'payload' => [],
            ]);
            self::fail('Expected FORBIDDEN reusing old instance after switch.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::FORBIDDEN, $e->errorCode);
        }
    }
}
