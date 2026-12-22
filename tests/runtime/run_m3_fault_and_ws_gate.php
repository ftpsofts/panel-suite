<?php

declare(strict_types=1);

/**
 * M3 Fault-Injection, Real OpenSwoole WebSocket Server, Rolling Deploy & Graceful Drain Gate.
 * Covers FLT-03 (real SIGKILL after DB commit), FLT-04 (real Redis kill & failover),
 * FLT-05 (stale fencing token), DB timeout rollback, OpenSwoole WS Origin/RBAC/push,
 * schema version rolling deploy check, and SIGTERM drain.
 */

use App\PanelSuite\DemoPanelFactory;
use App\PanelSuite\SchemaBootstrapper;
use Illuminate\Database\Capsule\Manager as Capsule;
use PanelSuite\Core\Contracts\FixedClock;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Core\Protocol\ReadinessChecker;
use PanelSuite\Core\Protocol\WsDispatcher;
use PanelSuite\Core\Storage\UploadLifecycleService;
use PanelSuite\Laravel\Policy\MembershipPolicy;
use PanelSuite\Laravel\Storage\LocalStorageAdapter;
use PanelSuite\Persistence\Eloquent\EloquentPersistenceAdapter;
use PanelSuite\State\Database\DatabaseIdempotencyLedger;
use PanelSuite\State\Database\DatabaseOutboxStore;
use PanelSuite\State\Redis\RedisLockManager;
use PanelSuite\State\Redis\RedisStateStore;

$repoRoot = dirname(__DIR__, 2);
require_once $repoRoot . '/vendor/autoload.php';
require_once $repoRoot . '/examples/laravel-react-m1/app/PanelSuite/DemoPanelFactory.php';
require_once $repoRoot . '/examples/laravel-react-m1/app/PanelSuite/SchemaBootstrapper.php';

// Child mode 1: Real SIGKILL crash worker after DB commit
if (getenv('PS_M3_CHILD_WORKER') === '1') {
    $dbPath = (string) getenv('PS_M3_DB');
    $redisPort = (int) getenv('PS_M3_REDIS_PORT');
    $instanceId = (string) getenv('PS_M3_INSTANCE_ID');

    touch($dbPath);
    $capsule = new Capsule;
    $capsule->addConnection(['driver' => 'sqlite', 'database' => $dbPath, 'prefix' => '', 'foreign_key_constraints' => true]);
    $db = $capsule->getConnection();
    $stateStore = new RedisStateStore('127.0.0.1', $redisPort);
    $outbox = new DatabaseOutboxStore($db);

    $dispatcher = new PanelDispatcher(
        panel: DemoPanelFactory::panelDefinition(),
        persistence: new EloquentPersistenceAdapter($db),
        stateStore: $stateStore,
        idempotency: new DatabaseIdempotencyLedger($db),
        policy: new MembershipPolicy($db),
        outbox: $outbox,
    );
    $dispatcher->setAfterDbCommitHook(static function (): void {
        posix_kill(getmypid(), SIGKILL);
    });

    $ctx = new RequestContext(
        correlationId: 'child-kill-1',
        panelId: 'admin',
        principal: new Principal('u-manager', 'panel', 'users', ['manager']),
        sessionId: 'sess-kill',
        tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
        clock: new FixedClock('2026-12-22T12:00:00Z'),
    );

    $dispatcher->dispatch($ctx, [
        'protocol_version' => '1.0.0',
        'request_id' => 'req-real-kill-1',
        'panel_id' => 'admin',
        'instance_id' => $instanceId,
        'schema_definition_version' => '1.0.0',
        'base_revision' => 1,
        'operation' => 'action.call',
        'target_id' => 'page/actions/create',
        'idempotency_key' => 'idem-real-kill-1',
        'payload' => ['data' => ['name' => 'Real SIGKILL Customer', 'email' => 'sigkill@example.test', 'country_code' => 'US', 'credit_limit' => '250.00']],
    ]);
    exit(0);
}

// Child mode 2: Real OpenSwoole WebSocket Server
if (getenv('PS_M3_WS_SERVER') === '1') {
    $dbPath = (string) getenv('PS_M3_DB');
    $redisPort = (int) getenv('PS_M3_REDIS_PORT');
    $wsPort = (int) getenv('PS_M3_WS_PORT');
    $readyFlag = (string) getenv('PS_M3_WS_READY');

    touch($dbPath);
    $capsule = new Capsule;
    $capsule->addConnection(['driver' => 'sqlite', 'database' => $dbPath, 'prefix' => '', 'foreign_key_constraints' => true]);
    $db = $capsule->getConnection();
    $stateStore = new RedisStateStore('127.0.0.1', $redisPort);
    $dispatcher = new PanelDispatcher(
        panel: DemoPanelFactory::panelDefinition(),
        persistence: new EloquentPersistenceAdapter($db),
        stateStore: $stateStore,
        idempotency: new DatabaseIdempotencyLedger($db),
        policy: new MembershipPolicy($db),
        outbox: new DatabaseOutboxStore($db),
    );
    $wsDispatcher = new WsDispatcher(DemoPanelFactory::panelDefinition(), $dispatcher);

    $server = new \OpenSwoole\WebSocket\Server('127.0.0.1', $wsPort);
    $server->set([
        'worker_num' => 1,
        'log_level' => 5,
        'max_wait_time' => 5,
    ]);

    $connCtx = [];

    $server->on('Start', static function () use ($readyFlag): void {
        file_put_contents($readyFlag, 'ready');
    });

    $server->on('Handshake', static function (\OpenSwoole\Http\Request $request, \OpenSwoole\Http\Response $response) use ($wsDispatcher, &$connCtx): bool {
        $headers = $request->header ?? [];
        $user = (string) ($headers['x-panel-user'] ?? '');
        $tenant = (string) ($headers['x-panel-tenant'] ?? 't-acme');
        $sessionId = (string) ($headers['x-panel-session'] ?? ('ws-sess-' . $request->fd));
        $origin = (string) ($headers['origin'] ?? 'http://localhost');

        if ($user === '') {
            $response->status(401);
            $response->end('Unauthorized');

            return false;
        }

        $ctx = new RequestContext(
            correlationId: 'ws-' . $request->fd,
            panelId: 'admin',
            principal: new Principal($user, 'panel', 'users', [$user === 'u-admin' ? 'admin' : 'manager']),
            sessionId: $sessionId,
            tenant: new TenantContext($tenant, $tenant === 't-beta' ? 'beta-south' : 'acme-north', $tenant),
            trustedOrigin: $origin,
            clock: new FixedClock('2026-12-22T12:00:00Z'),
        );

        try {
            $wsDispatcher->authenticateConnection($request->fd, $ctx);
        } catch (ProtocolException $e) {
            $response->status($e->errorCode->httpStatus());
            $response->end($e->getMessage());

            return false;
        }

        $connCtx[$request->fd] = $ctx;

        // Complete standard RFC 6455 handshake
        $secKey = (string) ($headers['sec-websocket-key'] ?? '');
        $accept = base64_encode(sha1($secKey . '258EAFA5-E914-47DA-95CA-C5AB0DC85B11', true));
        $response->header('Upgrade', 'websocket');
        $response->header('Connection', 'Upgrade');
        $response->header('Sec-WebSocket-Accept', $accept);
        $response->header('Sec-WebSocket-Version', '13');
        $response->status(101);
        $response->end();

        return true;
    });

    $server->on('Message', static function (\OpenSwoole\WebSocket\Server $srv, \OpenSwoole\WebSocket\Frame $frame) use ($wsDispatcher, &$connCtx): void {
        $ctx = $connCtx[$frame->fd] ?? null;
        if ($ctx === null) {
            return;
        }
        $payload = json_decode($frame->data, true);
        if (! is_array($payload)) {
            $srv->push($frame->fd, json_encode(['error' => ['code' => 'INVALID_PAYLOAD']], JSON_THROW_ON_ERROR));

            return;
        }
        try {
            $res = $wsDispatcher->handleMessage($frame->fd, $ctx, $payload);
            $srv->push($frame->fd, json_encode($res, JSON_THROW_ON_ERROR));
        } catch (ProtocolException $e) {
            $srv->push($frame->fd, json_encode([
                'error' => ['code' => $e->errorCode->value, 'message' => $e->getMessage(), 'retryable' => $e->errorCode->retryable()],
            ], JSON_THROW_ON_ERROR));
        }
    });

    $server->on('Close', static function ($srv, int $fd) use ($wsDispatcher, &$connCtx): void {
        $wsDispatcher->disconnect($fd);
        unset($connCtx[$fd]);
    });

    $server->start();
    exit(0);
}

// Coordinator Runner
$passed = 0;
$failed = 0;
$check = static function (string $name, bool $cond, string $detail = '') use (&$passed, &$failed): void {
    if ($cond) {
        $passed++;
        echo "[PASS] M3 Runtime/Fault Gate: {$name}\n";
    } else {
        $failed++;
        echo "[FAIL] M3 Runtime/Fault Gate: {$name} {$detail}\n";
    }
};

function freePort(): int
{
    $s = stream_socket_server('tcp://127.0.0.1:0');
    $name = (string) stream_socket_get_name($s, false);
    fclose($s);

    return (int) substr($name, (int) strrpos($name, ':') + 1);
}

function startRedis(int $port, string $dir)
{
    $cmd = sprintf('exec redis-server --port %d --bind 127.0.0.1 --dir %s --save "" --appendonly no --loglevel warning', $port, escapeshellarg($dir));
    $proc = proc_open($cmd, [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    for ($i = 0; $i < 40; $i++) {
        try {
            $r = new \Redis;
            if ($r->connect('127.0.0.1', $port, 0.2)) {
                $r->close();

                return $proc;
            }
        } catch (Throwable) {
        }
        usleep(50_000);
    }
    throw new RuntimeException('Failed to start ephemeral Redis');
}

function wsHandshake(int $port, array $headers): array
{
    $sock = stream_socket_client("tcp://127.0.0.1:{$port}", $errno, $errstr, 3);
    if (! $sock) {
        return ['status' => 0, 'sock' => null, 'raw' => $errstr];
    }
    $key = base64_encode(random_bytes(16));
    $req = "GET /ws HTTP/1.1\r\nHost: 127.0.0.1:{$port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {$key}\r\nSec-WebSocket-Version: 13\r\n";
    foreach ($headers as $k => $v) {
        $req .= "{$k}: {$v}\r\n";
    }
    $req .= "\r\n";
    fwrite($sock, $req);
    $resp = '';
    stream_set_timeout($sock, 2);
    while (! str_contains($resp, "\r\n\r\n")) {
        $chunk = fread($sock, 4096);
        if ($chunk === '' || $chunk === false) {
            break;
        }
        $resp .= $chunk;
    }
    preg_match('#HTTP/1\.[01]\s+(\d+)#', $resp, $m);

    return ['status' => (int) ($m[1] ?? 0), 'sock' => $sock, 'raw' => $resp];
}

function wsSendAndRead($sock, array $payload): array
{
    $json = json_encode($payload, JSON_THROW_ON_ERROR);
    $len = strlen($json);
    $mask = random_bytes(4);
    $header = chr(0x81);
    if ($len <= 125) {
        $header .= chr(0x80 | $len);
    } else {
        $header .= chr(0x80 | 126) . pack('n', $len);
    }
    $masked = '';
    for ($i = 0; $i < $len; $i++) {
        $masked .= $json[$i] ^ $mask[$i % 4];
    }
    fwrite($sock, $header . $mask . $masked);

    $b1 = ord((string) fread($sock, 1));
    $b2 = ord((string) fread($sock, 1));
    $rLen = $b2 & 0x7F;
    if ($rLen === 126) {
        $rLen = unpack('n', (string) fread($sock, 2))[1];
    } elseif ($rLen === 127) {
        $rLen = unpack('J', (string) fread($sock, 8))[1];
    }
    $body = '';
    while (strlen($body) < $rLen) {
        $chunk = fread($sock, $rLen - strlen($body));
        if ($chunk === '' || $chunk === false) {
            break;
        }
        $body .= $chunk;
    }

    return json_decode($body, true) ?: [];
}

$tmpDir = sys_get_temp_dir() . '/ps-m3-runtime-' . bin2hex(random_bytes(4));
mkdir($tmpDir . '/redis', 0770, true);
$dbPath = $tmpDir . '/test.sqlite';
$redisPort = freePort();
$wsPort = freePort();
$redisProc = startRedis($redisPort, $tmpDir . '/redis');

try {
    touch($dbPath);
    $capsule = new Capsule;
    $capsule->addConnection(['driver' => 'sqlite', 'database' => $dbPath, 'prefix' => '', 'foreign_key_constraints' => true]);
    $db = $capsule->getConnection();
    SchemaBootstrapper::migrateAndSeed($db, $repoRoot);

    $clock = new FixedClock('2026-12-22T12:00:00Z');
    $persistence = new EloquentPersistenceAdapter($db);
    $stateStore = new RedisStateStore('127.0.0.1', $redisPort, password: 'unused-if-unauth-ok');
    $stateStore = new RedisStateStore('127.0.0.1', $redisPort);
    $locks = new RedisLockManager('127.0.0.1', $redisPort);
    $idempotency = new DatabaseIdempotencyLedger($db);
    $outbox = new DatabaseOutboxStore($db);
    $policy = new MembershipPolicy($db);

    $dispatcher = new PanelDispatcher(
        panel: DemoPanelFactory::panelDefinition(),
        persistence: $persistence,
        stateStore: $stateStore,
        idempotency: $idempotency,
        policy: $policy,
        storage: new LocalStorageAdapter($tmpDir . '/q', $tmpDir . '/d'),
        lock: $locks,
        outbox: $outbox,
    );

    $mgrCtx = new RequestContext(
        correlationId: 'flt-mgr',
        panelId: 'admin',
        principal: new Principal('u-manager', 'panel', 'users', ['manager']),
        sessionId: 'sess-kill',
        tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
        clock: $clock,
    );

    // 1. FLT-03: Real SIGKILL Worker Process Crash Recovery
    $boot = $dispatcher->bootstrap($mgrCtx, 'customers.create');
    $iid = $boot['instance_id'];
    $cmd = sprintf(
        'PS_M3_CHILD_WORKER=1 PS_M3_DB=%s PS_M3_REDIS_PORT=%d PS_M3_INSTANCE_ID=%s %s %s',
        escapeshellarg($dbPath),
        $redisPort,
        escapeshellarg($iid),
        escapeshellarg(PHP_BINARY),
        escapeshellarg(__FILE__),
    );
    $childProc = proc_open($cmd, [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $cPipes);
    $exitStatus = proc_close($childProc);
    $check('FLT-03: Child worker killed via SIGKILL after DB commit', $exitStatus !== 0);
    $check(
        'FLT-03: Exactly 1 customer + 1 outbox committed while Redis stayed at rev 1',
        $db->table('customers')->where('email', '=', 'sigkill@example.test')->count() === 1
            && count($outbox->pending('t-acme')) === 1
            && $stateStore->load($iid)?->revision === 1,
    );

    $retryRes = $dispatcher->dispatch($mgrCtx, [
        'protocol_version' => '1.0.0', 'request_id' => 'req-retry-kill', 'panel_id' => 'admin',
        'instance_id' => $iid, 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
        'operation' => 'action.call', 'target_id' => 'page/actions/create', 'idempotency_key' => 'idem-real-kill-1',
        'payload' => ['data' => ['name' => 'Real SIGKILL Customer', 'email' => 'sigkill@example.test', 'country_code' => 'US', 'credit_limit' => '250.00']],
    ]);
    $check(
        'FLT-03: Retry reconciles Redis projection to rev 2 with single DB/outbox record',
        $retryRes['revision'] === 2 && $stateStore->load($iid)?->revision === 2
            && $db->table('customers')->where('email', '=', 'sigkill@example.test')->count() === 1
            && count($outbox->pending('t-acme')) === 1,
    );

    // 2. FLT-05: Stale Fencing Token Rejection on Attachment Promote
    $uploadSvc = new UploadLifecycleService($persistence, new LocalStorageAdapter($tmpDir . '/q', $tmpDir . '/d'), $idempotency, $locks);
    $grant = $uploadSvc->initiateGrant($mgrCtx, 'doc.png', 16, 'image/png');
    $uploadSvc->uploadToQuarantine($mgrCtx, $grant['id'], "\x89PNG\r\n\x1a\n12345678");
    $l1 = $locks->acquire('att:' . $grant['id'], 'worker-a', 100);
    $locks->release('att:' . $grant['id'], 'worker-a');
    $l2 = $locks->acquire('att:' . $grant['id'], 'worker-b', 5000);
    // Simulate worker-b advancing stored fencing token via conditional DB update
    $persistence->updateRecordConditional($mgrCtx, 'attachments', $grant['id'], ['state' => 'quarantined'], ['fencing_token' => $l2->fencingToken]);
    $staleRejected = false;
    try {
        $uploadSvc->finalize($mgrCtx, $grant['id'], 'idem-stale-fence', 'orders', 'o-1', fencingToken: $l1->fencingToken);
    } catch (ProtocolException $e) {
        $staleRejected = $e->errorCode === ErrorCode::STALE_FENCING_TOKEN;
    }
    $check('FLT-05: Stale fencing token 1 < 2 rejected cleanly (409)', $staleRejected);
    $locks->release('att:' . $grant['id'], 'worker-b');

    // 3. Rolling deployment schema_definition_version mismatch triggers SCHEMA_VERSION_STALE
    $staleSchemaRejected = false;
    try {
        $dispatcher->dispatch($mgrCtx, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-schema-stale', 'panel_id' => 'admin',
            'instance_id' => $iid, 'schema_definition_version' => '0.9.0', 'base_revision' => 2,
            'operation' => 'field.update', 'target_id' => 'form/name', 'payload' => ['value' => 'Test'],
        ]);
    } catch (ProtocolException $e) {
        $staleSchemaRejected = $e->errorCode === ErrorCode::SCHEMA_VERSION_STALE;
    }
    $check('Rolling Deploy: Mismatched schema_definition_version returns SCHEMA_VERSION_STALE', $staleSchemaRejected);

    // 4. Real OpenSwoole WebSocket Server: Origin allowlist, Auth, Intent Dispatch & Graceful SIGTERM Drain
    $wsReady = $tmpDir . '/ws.ready';
    $wsCmd = sprintf(
        'PS_M3_WS_SERVER=1 PS_M3_DB=%s PS_M3_REDIS_PORT=%d PS_M3_WS_PORT=%d PS_M3_WS_READY=%s exec %s %s',
        escapeshellarg($dbPath),
        $redisPort,
        $wsPort,
        escapeshellarg($wsReady),
        escapeshellarg(PHP_BINARY),
        escapeshellarg(__FILE__),
    );
    $wsProc = proc_open($wsCmd, [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $wsPipes);
    for ($i = 0; $i < 40 && ! is_file($wsReady); $i++) {
        usleep(50_000);
    }

    $unauthWs = wsHandshake($wsPort, ['Origin' => 'http://localhost']);
    $check('OpenSwoole WS rejects unauthenticated handshake (401)', $unauthWs['status'] === 401);
    if (is_resource($unauthWs['sock'])) {
        fclose($unauthWs['sock']);
    }

    $evilWs = wsHandshake($wsPort, ['Origin' => 'https://evil.example', 'X-Panel-User' => 'u-manager', 'X-Panel-Tenant' => 't-acme']);
    $check('OpenSwoole WS rejects untrusted Origin (403)', $evilWs['status'] === 403);
    if (is_resource($evilWs['sock'])) {
        fclose($evilWs['sock']);
    }

    $goodWs = wsHandshake($wsPort, ['Origin' => 'http://localhost', 'X-Panel-User' => 'u-manager', 'X-Panel-Tenant' => 't-acme', 'X-Panel-Session' => 'sess-kill']);
    $check('OpenSwoole WS upgrades authenticated same-origin connection (101)', $goodWs['status'] === 101);
    $wsFrameRes = wsSendAndRead($goodWs['sock'], [
        'protocol_version' => '1.0.0', 'request_id' => 'ws-live-1', 'panel_id' => 'admin',
        'instance_id' => $iid, 'schema_definition_version' => '1.0.0', 'base_revision' => 2,
        'operation' => 'field.update', 'target_id' => 'form/name', 'payload' => ['value' => 'Live WS Update'],
    ]);
    $check('OpenSwoole WS dispatches intent through PanelDispatcher & increments rev to 3', ($wsFrameRes['revision'] ?? 0) === 3, json_encode($wsFrameRes) ?: '');
    fclose($goodWs['sock']);

    $wsStatus = proc_get_status($wsProc);
    if ($wsStatus['running']) {
        posix_kill($wsStatus['pid'], SIGTERM);
    }
    $wsExit = proc_close($wsProc);
    $check('Graceful SIGTERM drains OpenSwoole WS server cleanly (exit 0)', $wsExit === 0);

    // 5. FLT-04: Real Redis Process Outage -> Explicit 503 (Zero Memory Fallback) -> Restart Failover Recovery
    $readiness = new ReadinessChecker($persistence, $stateStore, $locks);
    $check('FLT-04 Pre-outage readiness returns 200', $readiness->check()['http_status'] === 200);

    $rStatus = proc_get_status($redisProc);
    posix_kill($rStatus['pid'], SIGKILL);
    proc_close($redisProc);
    $redisProc = null;

    $downHealth = $readiness->check();
    $check('FLT-04 During Redis outage /health/ready returns 503', $downHealth['http_status'] === 503 && $downHealth['ready'] === false);
    $outage503 = false;
    try {
        $dispatcher->dispatch($mgrCtx, [
            'protocol_version' => '1.0.0', 'request_id' => 'req-redis-down', 'panel_id' => 'admin',
            'instance_id' => $iid, 'schema_definition_version' => '1.0.0', 'base_revision' => 3,
            'operation' => 'field.update', 'target_id' => 'form/name', 'payload' => ['value' => 'Should Fail'],
        ]);
    } catch (ProtocolException $e) {
        $outage503 = $e->errorCode === ErrorCode::STATE_STORE_UNAVAILABLE && $e->errorCode->httpStatus() === 503;
    }
    $check('FLT-04 Intent during Redis outage throws 503 STATE_STORE_UNAVAILABLE (no memory fallback)', $outage503);

    $redisProc = startRedis($redisPort, $tmpDir . '/redis');
    $check('FLT-04 After Redis failover restart readiness recovers to 200', $readiness->check()['http_status'] === 200);
} finally {
    if (is_resource($redisProc)) {
        proc_terminate($redisProc);
        proc_close($redisProc);
    }
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($tmpDir, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
    foreach ($it as $item) {
        $item->isDir() ? @rmdir($item->getPathname()) : @unlink($item->getPathname());
    }
    @rmdir($tmpDir);
}

echo "\nM3 Runtime/Fault Gate Summary: {$passed} passed, {$failed} failed\n";
exit($failed === 0 ? 0 : 1);
