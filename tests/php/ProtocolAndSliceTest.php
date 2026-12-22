<?php

declare(strict_types=1);

namespace PanelSuite\Tests;

use App\PanelSuite\DemoPanelFactory;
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
use PanelSuite\Core\Schema\Get;
use PanelSuite\Core\Schema\Set;
use PanelSuite\Laravel\Policy\MembershipPolicy;
use PanelSuite\Persistence\Eloquent\EloquentPersistenceAdapter;
use PanelSuite\State\Database\DatabaseIdempotencyLedger;
use PanelSuite\State\Database\DatabaseStateStore;
use PHPUnit\Framework\TestCase;

require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/DemoPanelFactory.php';
require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/SchemaBootstrapper.php';

final class ProtocolAndSliceTest extends TestCase
{
    private ConnectionInterface $db;
    private PanelDispatcher $dispatcher;
    private FixedClock $clock;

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
        $repoRoot = dirname(__DIR__, 2);
        SchemaBootstrapper::migrateAndSeed($this->db, $repoRoot);

        $this->clock = new FixedClock('2026-12-22T12:00:00Z');
        $this->dispatcher = new PanelDispatcher(
            panel: DemoPanelFactory::panelDefinition(),
            persistence: new EloquentPersistenceAdapter($this->db),
            stateStore: new DatabaseStateStore($this->db),
            idempotency: new DatabaseIdempotencyLedger($this->db),
            policy: new MembershipPolicy($this->db),
        );
    }

    private function ctx(string $userId, string $tenantId, string $role = 'admin', string $locale = 'en-US', string $currency = 'USD'): RequestContext
    {
        return new RequestContext(
            correlationId: 'cor-test-' . $userId,
            panelId: 'admin',
            principal: new Principal($userId, 'panel', 'users', [$role]),
            sessionId: 'sess-' . $userId,
            tenant: new TenantContext($tenantId, $tenantId === 't-acme' ? 'acme-north' : 'beta-south', $tenantId, $currency),
            locale: $locale,
            timezone: 'America/New_York',
            currency: $currency,
            clock: $this->clock,
        );
    }

    public function testTenantScopingAndMaskedFieldOmission(): void
    {
        $viewer = $this->ctx('u-viewer', 't-acme', 'viewer');
        $boot = $this->dispatcher->bootstrap($viewer, 'customers.list');

        $rows = $boot['snapshot']['table']['rows'];
        self::assertCount(2, $rows); // c-1 and c-2 only; c-3 (t-beta) excluded
        self::assertSame('c-1', $rows[0]['id']);
        self::assertSame('***-001', $rows[0]['cells']['tax_id']['display']);
        self::assertArrayNotHasKey('raw', $rows[0]['cells']['tax_id']);
        self::assertSame('$1,234.57', $rows[0]['cells']['credit_limit']['display']);
        self::assertFalse($boot['snapshot']['resource']['can_create']);
    }

    public function testCustomerCrudAndDependentFieldReactivityAndSetHookSemantics(): void
    {
        $mgr = $this->ctx('u-manager', 't-acme', 'manager');
        $boot = $this->dispatcher->bootstrap($mgr, 'customers.create');
        $instId = $boot['instance_id'];

        $updateRes = $this->dispatcher->dispatch($mgr, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-1',
            'panel_id' => 'admin',
            'instance_id' => $instId,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'field.update',
            'target_id' => 'form/country_code',
            'edit_seq' => 1,
            'payload' => ['value' => 'CA'],
        ]);

        self::assertSame(2, $updateRes['revision']);
        self::assertSame(['form/country_code' => 1], $updateRes['ack_edit_seq']);
        self::assertNotEmpty($updateRes['server_mutations']);
        self::assertSame('form/notes', $updateRes['server_mutations'][0]['path']);

        // Create record
        $createReq = [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-2',
            'panel_id' => 'admin',
            'instance_id' => $instId,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 2,
            'operation' => 'action.call',
            'target_id' => 'page/actions/create',
            'idempotency_key' => 'idem-create-cust-1',
            'payload' => [
                'data' => [
                    'name' => 'Nadia Okafor',
                    'email' => 'nadia@example.test',
                    'country_code' => 'CA',
                    'credit_limit' => '750.00',
                    'notes' => 'Tax Region: CA- (Draft)',
                ],
            ],
        ];
        $createRes = $this->dispatcher->dispatch($mgr, $createReq);
        self::assertSame(3, $createRes['revision']);
        self::assertSame('toast', $createRes['effects'][0]['type']);
        self::assertSame(3, $this->db->table('customers')->where('tenant_id', '=', 't-acme')->count());

        // Duplicate idempotency key with identical payload replays without second insert
        $replayReq = $createReq;
        $replayReq['request_id'] = 'req-2-retry';
        $replayReq['base_revision'] = 3;
        $replayRes = $this->dispatcher->dispatch($mgr, $replayReq);
        self::assertSame($createRes['effects'], $replayRes['effects']);
        self::assertSame(3, $this->db->table('customers')->where('tenant_id', '=', 't-acme')->count());

        // Duplicate idempotency key with DIFFERENT payload throws 409 IDEMPOTENCY_PAYLOAD_MISMATCH
        $tamperedReq = $replayReq;
        $tamperedReq['payload']['data']['name'] = 'Tampered Name';
        try {
            $this->dispatcher->dispatch($mgr, $tamperedReq);
            self::fail('Expected IDEMPOTENCY_PAYLOAD_MISMATCH');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::IDEMPOTENCY_PAYLOAD_MISMATCH, $e->errorCode);
        }

        // Verify programmatic Set default does not cascade recursively
        $state = ['a' => '1', 'b' => '2'];
        $set = new Set($state);
        $set('b', '3'); // default shouldCallUpdatedHooks=false
        $drained = $set->drainMutations();
        self::assertFalse($drained[0]['triggerHooks']);
    }

    public function testOrdersMassAssignmentGuardAndCrossTenantRejection(): void
    {
        $mgr = $this->ctx('u-manager', 't-acme', 'manager');
        $boot = $this->dispatcher->bootstrap($mgr, 'orders.create');
        $instId = $boot['instance_id'];

        // Cross-tenant customer c-3 (belongs to t-beta) rejected by validation
        $badOrder = $this->dispatcher->dispatch($mgr, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-ord-bad',
            'panel_id' => 'admin',
            'instance_id' => $instId,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'action.call',
            'target_id' => 'page/actions/create',
            'idempotency_key' => 'idem-ord-bad-1',
            'payload' => [
                'data' => [
                    'customer_id' => 'c-3',
                    'order_number' => 'ORD-9999',
                    'status' => 'draft',
                    'order_date' => '2026-12-22',
                ],
            ],
        ]);
        self::assertArrayHasKey('data.customer_id', $badOrder['validation_errors']);

        // Valid customer c-1 with mass-assignment attempt on total_amount & tenant_id
        $goodOrder = $this->dispatcher->dispatch($mgr, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-ord-good',
            'panel_id' => 'admin',
            'instance_id' => $instId,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'action.call',
            'target_id' => 'page/actions/create',
            'idempotency_key' => 'idem-ord-good-1',
            'payload' => [
                'data' => [
                    'customer_id' => 'c-1',
                    'order_number' => 'ORD-1009',
                    'status' => 'pending',
                    'order_date' => '2026-12-22',
                    'total_amount' => '99999.00',
                    'tenant_id' => 't-beta',
                ],
            ],
        ]);
        self::assertSame([], $goodOrder['validation_errors']);
        $created = (array) $this->db->table('orders')->where('order_number', '=', 'ORD-1009')->first();
        self::assertSame('t-acme', $created['tenant_id']);
        self::assertEquals(0.0, (float) $created['total_amount']);
    }

    public function testSecurityRejectionsStaleRevisionResyncAndCapabilityBootCheck(): void
    {
        $adminAcme = $this->ctx('u-admin', 't-acme', 'admin');
        $betaOnly = $this->ctx('u-beta-only', 't-beta', 'admin');

        $boot = $this->dispatcher->bootstrap($adminAcme, 'customers.edit', 'c-1');
        $instId = $boot['instance_id'];

        // Stale base_revision
        try {
            $this->dispatcher->dispatch($adminAcme, [
                'protocol_version' => '1.0.0',
                'request_id' => 'req-stale',
                'panel_id' => 'admin',
                'instance_id' => $instId,
                'schema_definition_version' => '1.0.0',
                'base_revision' => 99,
                'operation' => 'field.update',
                'target_id' => 'form/name',
                'payload' => ['value' => 'Nope'],
            ]);
            self::fail('Expected REVISION_CONFLICT');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::REVISION_CONFLICT, $e->errorCode);
        }

        // Cross-tenant instance hijack attempt
        try {
            $this->dispatcher->dispatch($betaOnly, [
                'protocol_version' => '1.0.0',
                'request_id' => 'req-hijack',
                'panel_id' => 'admin',
                'instance_id' => $instId,
                'schema_definition_version' => '1.0.0',
                'base_revision' => 1,
                'operation' => 'resync',
                'target_id' => 'panel/resync',
                'payload' => [],
            ]);
            self::fail('Expected FORBIDDEN');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::FORBIDDEN, $e->errorCode);
        }

        // Prototype pollution payload
        try {
            $this->dispatcher->dispatch($adminAcme, [
                'protocol_version' => '1.0.0',
                'request_id' => 'req-proto',
                'panel_id' => 'admin',
                'instance_id' => $instId,
                'schema_definition_version' => '1.0.0',
                'base_revision' => 1,
                'operation' => 'field.update',
                'target_id' => 'form/name',
                'payload' => ['__proto__' => ['polluted' => true]],
            ]);
            self::fail('Expected INVALID_PAYLOAD');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::INVALID_PAYLOAD, $e->errorCode);
        }

        // Unknown required capability
        try {
            $this->dispatcher->bootstrap($adminAcme, 'customers.list', null, ['persistence.operations.imaginary_join']);
            self::fail('Expected CAPABILITY_UNSUPPORTED');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::CAPABILITY_UNSUPPORTED, $e->errorCode);
        }

        // Reconnect / Resync restores full snapshot
        $resync = $this->dispatcher->dispatch($adminAcme, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-resync',
            'panel_id' => 'admin',
            'instance_id' => $instId,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 0,
            'operation' => 'resync',
            'target_id' => 'panel/resync',
            'payload' => [],
        ]);
        self::assertSame('snapshot', $resync['sync_mode']);
        self::assertSame('Alex Rivera', $resync['snapshot']['fields']['form/name']);

        // Boot capability rejection on limited adapter (TC-PERSIST-BOOT-REJECT)
        $limitedAdapter = new class implements PersistencePort {
            public function capabilities(): PersistenceCapabilities
            {
                return new PersistenceCapabilities('limited', '0.1.0', 'flat-limited', ['offset_pagination' => false], ['acid_transactions' => false]);
            }
            public function queryRecords(RequestContext $ctx, string $resource, TableQuery $query): TablePage { return new TablePage([], 0, 1, 15); }
            public function findScopedRecord(RequestContext $ctx, string $resource, string $id): ?array { return null; }
            public function createRecord(RequestContext $ctx, string $resource, array $data): array { return []; }
            public function updateRecordOptimistic(RequestContext $ctx, string $resource, string $id, int $expectedVersion, array $data): ?array { return null; }
            public function deleteRecord(RequestContext $ctx, string $resource, string $id): bool { return false; }
            public function existsScoped(RequestContext $ctx, string $resource, string $id): bool { return false; }
            public function transaction(callable $fn): mixed { return $fn(); }
            public function healthCheck(): bool { return true; }
        };

        $this->expectException(ProtocolException::class);
        new PanelDispatcher(
            panel: DemoPanelFactory::panelDefinition(),
            persistence: $limitedAdapter,
            stateStore: new DatabaseStateStore($this->db),
            idempotency: new DatabaseIdempotencyLedger($this->db),
            policy: new MembershipPolicy($this->db),
        );
    }
}
