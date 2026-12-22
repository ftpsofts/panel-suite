<?php

declare(strict_types=1);

namespace PanelSuite\Tests;

use App\PanelSuite\DemoPanelFactory;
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
use PanelSuite\Core\Protocol\ReadinessChecker;
use PanelSuite\Core\Protocol\WsDispatcher;
use PanelSuite\Laravel\Policy\MembershipPolicy;
use PanelSuite\Persistence\Eloquent\EloquentPersistenceAdapter;
use PanelSuite\State\Database\DatabaseIdempotencyLedger;
use PanelSuite\State\Database\DatabaseOutboxStore;
use PanelSuite\State\Redis\RedisLockManager;
use PanelSuite\State\Redis\RedisStateStore;
use PHPUnit\Framework\TestCase;

require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/DemoPanelFactory.php';
require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/SchemaBootstrapper.php';

final class M3Batch6RedisOutboxWsTest extends TestCase
{
    private ConnectionInterface $db;
    private FixedClock $clock;
    private EloquentPersistenceAdapter $persistence;
    private DatabaseIdempotencyLedger $idempotency;
    private DatabaseOutboxStore $outbox;
    private MembershipPolicy $policy;
    /** @var resource|null */
    private mixed $redisProc = null;
    private int $redisPort = 0;
    private string $redisDir = '';

    protected function setUp(): void
    {
        parent::setUp();
        $sock = stream_socket_server('tcp://127.0.0.1:0');
        $name = is_resource($sock) ? (string) stream_socket_get_name($sock, false) : '127.0.0.1:16379';
        if (is_resource($sock)) {
            fclose($sock);
        }
        $this->redisPort = (int) substr($name, (int) strrpos($name, ':') + 1);
        $this->redisDir = sys_get_temp_dir() . '/ps-redis-test-' . bin2hex(random_bytes(4));
        mkdir($this->redisDir, 0770, true);
        $cmd = sprintf(
            'exec redis-server --port %d --bind 127.0.0.1 --dir %s --save "" --appendonly no --loglevel warning',
            $this->redisPort,
            escapeshellarg($this->redisDir),
        );
        $descriptors = [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
        $proc = proc_open($cmd, $descriptors, $pipes);
        if (is_resource($proc)) {
            $this->redisProc = $proc;
            // Wait up to 2s for ephemeral redis-server to accept TCP connections
            for ($i = 0; $i < 40; $i++) {
                try {
                    $r = new \Redis;
                    if ($r->connect('127.0.0.1', $this->redisPort, 0.2)) {
                        $r->close();
                        break;
                    }
                } catch (\Throwable) {
                }
                usleep(50_000);
            }
        }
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
        $this->idempotency = new DatabaseIdempotencyLedger($this->db);
        $this->outbox = new DatabaseOutboxStore($this->db);
        $this->policy = new MembershipPolicy($this->db);
    }

    protected function tearDown(): void
    {
        if (is_resource($this->redisProc)) {
            proc_terminate($this->redisProc);
            proc_close($this->redisProc);
            $this->redisProc = null;
        }
        if ($this->redisDir !== '' && is_dir($this->redisDir)) {
            foreach (glob($this->redisDir . '/*') ?: [] as $f) {
                @unlink($f);
            }
            @rmdir($this->redisDir);
        }
        parent::tearDown();
    }

    public function test_redis_state_cas_fencing_tokens_outbox_crash_recovery_and_ws(): void
    {
        $prefix = 'ps:test:' . bin2hex(random_bytes(4)) . ':';
        $stateStore = new RedisStateStore('127.0.0.1', $this->redisPort, 1.5, null, 0, $prefix . 'inst:');
        $locks = new RedisLockManager('127.0.0.1', $this->redisPort, 1.5, null, $prefix . 'lock:');
        self::assertTrue($stateStore->healthCheck());

        // FLT-05: Monotonic Redis fencing tokens
        $leaseA = $locks->acquire('res-1', 'worker-a', 100);
        self::assertNotNull($leaseA);
        self::assertSame(1, $leaseA->fencingToken);
        // Contended before expiry returns null
        self::assertNull($locks->acquire('res-1', 'worker-b', 5000));
        // Release cleanly by owner, worker B acquires token 2
        self::assertTrue($locks->release('res-1', 'worker-a'));
        $leaseB = $locks->acquire('res-1', 'worker-b', 5000);
        self::assertNotNull($leaseB);
        self::assertSame(2, $leaseB->fencingToken);
        $locks->release('res-1', 'worker-b');

        // FLT-03: Outbox + Crash recovery before Redis StateStorePort update
        $dispatcher = new PanelDispatcher(
            panel: DemoPanelFactory::panelDefinition(),
            persistence: $this->persistence,
            stateStore: $stateStore,
            idempotency: $this->idempotency,
            policy: $this->policy,
            lock: $locks,
            outbox: $this->outbox,
        );

        $ctx = new RequestContext(
            correlationId: 'corr-flt03',
            panelId: 'admin',
            principal: new Principal('u-manager', 'panel', 'users', ['manager']),
            sessionId: 'sess-flt03',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: $this->clock,
        );

        $boot = $dispatcher->bootstrap($ctx, 'customers.create', requestedInstanceId: 'inst-flt03-' . bin2hex(random_bytes(4)));
        $iid = $boot['instance_id'];

        $dispatcher->setAfterDbCommitHook(static function (): void {
            throw new \RuntimeException('SIMULATED_CRASH_BEFORE_STATE_CAS');
        });

        try {
            $dispatcher->dispatch($ctx, [
                'protocol_version' => '1.0.0',
                'request_id' => 'req-flt03-1',
                'panel_id' => 'admin',
                'instance_id' => $iid,
                'schema_definition_version' => '1.0.0',
                'base_revision' => 1,
                'operation' => 'action.call',
                'target_id' => 'page/actions/create',
                'idempotency_key' => 'idem-flt03-1',
                'payload' => ['data' => ['name' => 'Crash Survivor', 'email' => 'crash@example.test', 'country_code' => 'US', 'credit_limit' => '100.00']],
            ]);
            self::fail('Expected simulated crash after DB commit.');
        } catch (\RuntimeException $e) {
            self::assertSame('SIMULATED_CRASH_BEFORE_STATE_CAS', $e->getMessage());
        }

        // Verify DB row + outbox row committed once, while Redis revision is still 1
        self::assertSame(1, $this->db->table('customers')->where('email', '=', 'crash@example.test')->count());
        self::assertCount(1, $this->outbox->pending('t-acme'));
        self::assertSame(1, $stateStore->load($iid)?->revision);

        // Clear fault hook and retry Step 2 with same idempotency_key & base_revision=1
        $dispatcher->setAfterDbCommitHook(null);
        $retry = $dispatcher->dispatch($ctx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-flt03-2',
            'panel_id' => 'admin',
            'instance_id' => $iid,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'action.call',
            'target_id' => 'page/actions/create',
            'idempotency_key' => 'idem-flt03-1',
            'payload' => ['data' => ['name' => 'Crash Survivor', 'email' => 'crash@example.test', 'country_code' => 'US', 'credit_limit' => '100.00']],
        ]);
        self::assertSame(2, $retry['revision']);
        // Still only 1 customer row and 1 outbox row!
        self::assertSame(1, $this->db->table('customers')->where('email', '=', 'crash@example.test')->count());
        self::assertCount(1, $this->outbox->pending('t-acme'));
        // And Redis StateStore projection has now been reconciled to revision 2 + customers.edit!
        $reconciled = $stateStore->load($iid);
        self::assertSame(2, $reconciled?->revision);
        self::assertSame('customers.edit', $reconciled?->routeId);

        // Step 3: Modified payload with same idempotency_key -> 409 IDEMPOTENCY_PAYLOAD_MISMATCH
        try {
            $dispatcher->dispatch($ctx, [
                'protocol_version' => '1.0.0',
                'request_id' => 'req-flt03-3',
                'panel_id' => 'admin',
                'instance_id' => $iid,
                'schema_definition_version' => '1.0.0',
                'base_revision' => 2,
                'operation' => 'action.call',
                'target_id' => 'page/actions/create',
                'idempotency_key' => 'idem-flt03-1',
                'payload' => ['data' => ['name' => 'TAMPERED NAME', 'email' => 'crash@example.test', 'country_code' => 'US', 'credit_limit' => '100.00']],
            ]);
            self::fail('Expected IDEMPOTENCY_PAYLOAD_MISMATCH.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::IDEMPOTENCY_PAYLOAD_MISMATCH, $e->errorCode);
        }

        // WebSocket dispatcher: Origin allowlist, tenant binding, and same-dispatcher routing
        $ws = new WsDispatcher(DemoPanelFactory::panelDefinition(), $dispatcher);
        $evilOriginCtx = new RequestContext(
            correlationId: 'ws-evil',
            panelId: 'admin',
            principal: new Principal('u-manager', 'panel', 'users', ['manager']),
            sessionId: 'sess-flt03',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            trustedOrigin: 'https://evil.example',
            clock: $this->clock,
        );
        try {
            $ws->authenticateConnection(99, $evilOriginCtx);
            self::fail('Expected untrusted WS origin rejection.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::FORBIDDEN, $e->errorCode);
        }

        $ws->authenticateConnection(1, $ctx);
        $betaCtx = new RequestContext(
            correlationId: 'ws-beta',
            panelId: 'admin',
            principal: new Principal('u-beta-only', 'panel', 'users', ['admin']),
            sessionId: 'sess-beta',
            tenant: new TenantContext('t-beta', 'beta-south', 'Beta South'),
            clock: $this->clock,
        );
        $ws->authenticateConnection(2, $betaCtx);
        self::assertSame([1], $ws->subscribedConnections('t-acme'));
        self::assertSame([2], $ws->subscribedConnections('t-beta'));

        $wsRes = $ws->handleMessage(1, $ctx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'ws-req-1',
            'panel_id' => 'admin',
            'instance_id' => $iid,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 2,
            'operation' => 'field.update',
            'target_id' => 'form/name',
            'payload' => ['value' => 'Updated Over WS'],
        ]);
        self::assertSame(3, $wsRes['revision']);

        // Unreachable Redis port triggers explicit 503 STATE_STORE_UNAVAILABLE without memory fallback or credential leaks
        $downStore = new RedisStateStore('127.0.0.1', 63999, 0.2, 'super-secret-redis-password');
        $readiness = new ReadinessChecker($this->persistence, $downStore);
        $health = $readiness->check();
        self::assertSame(503, $health['http_status']);
        self::assertFalse($health['ready']);
        self::assertStringNotContainsString('super-secret', json_encode($health, JSON_THROW_ON_ERROR));

        try {
            $downStore->load('any-id');
            self::fail('Expected STATE_STORE_UNAVAILABLE on unreachable Redis.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::STATE_STORE_UNAVAILABLE, $e->errorCode);
            self::assertStringNotContainsString('super-secret', $e->getMessage());
        }

        $stateStore->delete($iid);
    }
}
