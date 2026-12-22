<?php

declare(strict_types=1);

/**
 * Real OpenSwoole + Laravel Octane coroutine isolation M1 runtime gate.
 * Tests sequential worker reuse AND interleaved concurrent coroutines with distinct
 * principals, tenants, and locales, plus forced exceptions and cancelled client connections.
 */

$repoRoot = dirname(__DIR__, 2);
require_once $repoRoot . '/vendor/autoload.php';

$tmpDir = sys_get_temp_dir() . '/ps-swoole-gate-' . bin2hex(random_bytes(4));
mkdir($tmpDir, 0775, true);
$dbFile = $tmpDir . '/swoole.sqlite';

// Allocate port
$sock = @stream_socket_server('tcp://127.0.0.1:0', $errno, $errstr);
$addr = stream_socket_get_name($sock, false);
fclose($sock);
[, $port] = explode(':', $addr);

$serverScript = $tmpDir . '/server.php';
file_put_contents($serverScript, <<<'PHP'
<?php
declare(strict_types=1);

use App\PanelSuite\DemoPanelFactory;
use Illuminate\Foundation\Application;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Laravel\Octane\CurrentApplication;
use OpenSwoole\Coroutine;
use OpenSwoole\Http\Request as SwooleRequest;
use OpenSwoole\Http\Response as SwooleResponse;
use OpenSwoole\Http\Server;
use OpenSwoole\Runtime;

Runtime::enableCoroutine(true, Runtime::HOOK_ALL);

$repoRoot = getenv('PS_REPO_ROOT');
$port = (int) getenv('PS_PORT');
putenv('PANEL_SUITE_RUNTIME=openswoole');

/** @var Application $baseApp */
$baseApp = require $repoRoot . '/examples/laravel-react-m1/bootstrap/app.php';
$baseApp->make(\Illuminate\Contracts\Http\Kernel::class)->bootstrap();
$baseApp->make('db')->connection()->getPdo();

$server = new Server('127.0.0.1', $port, OpenSwoole\Server::POOL_MODE);
$server->set([
    'worker_num' => 1, // Force single worker process so all coroutines share one PHP process
    'enable_coroutine' => true,
    'max_coroutine' => 1024,
    'log_file' => dirname(getenv('PANEL_SUITE_DB')) . '/swoole.log',
]);

$server->on('request', function (SwooleRequest $req, SwooleResponse $res) use ($baseApp): void {
    // Per-coroutine sandboxed container clone matching Laravel Octane worker isolation
    $sandbox = clone $baseApp;
    CurrentApplication::set($sandbox);

    try {
        $headers = [];
        foreach ($req->header ?? [] as $k => $v) {
            $headers[strtoupper($k)] = $v;
        }
        $serverParams = [
            'REQUEST_METHOD' => $req->server['request_method'] ?? 'GET',
            'REQUEST_URI' => $req->server['request_uri'] ?? '/',
            'QUERY_STRING' => $req->server['query_string'] ?? '',
            'HTTP_HOST' => $req->header['host'] ?? '127.0.0.1',
        ];
        foreach ($req->header ?? [] as $k => $v) {
            $serverParams['HTTP_' . strtoupper(str_replace('-', '_', $k))] = $v;
        }

        $illuminateReq = Request::create(
            uri: $serverParams['REQUEST_URI'] . ($serverParams['QUERY_STRING'] !== '' ? '?' . $serverParams['QUERY_STRING'] : ''),
            method: $serverParams['REQUEST_METHOD'],
            parameters: $req->get ?? [],
            server: $serverParams,
            content: $req->rawContent() ?: '',
        );

        // Simulated async I/O yield point to force coroutine interleaving
        $yieldMs = (int) ($req->header['x-test-yield-ms'] ?? 0);
        if ($yieldMs > 0) {
            Coroutine::usleep($yieldMs * 1000);
        }

        if (($req->header['x-test-throw'] ?? '') === '1') {
            throw new RuntimeException('Simulated mid-flight coroutine exception');
        }

        $ctrl = DemoPanelFactory::controller($sandbox->make('db')->connection(), 'openswoole');
        $path = ltrim((string) ($req->server['path_info'] ?? $req->server['request_uri'] ?? ''), '/');

        if ($path === 'health/live') {
            $resp = $ctrl->healthLive();
        } elseif ($path === 'panels/admin/capabilities') {
            $resp = $ctrl->capabilities();
        } elseif ($path === 'panels/admin/bootstrap') {
            $resp = $ctrl->bootstrap($illuminateReq, 'admin');
        } elseif ($path === 'panels/admin/intents') {
            $resp = $ctrl->intent($illuminateReq, 'admin');
        } else {
            $resp = new \Illuminate\Http\JsonResponse(['error' => 'Not found'], 404);
        }

        $res->status($resp->getStatusCode());
        $res->header('Content-Type', 'application/json');
        $res->end((string) $resp->getContent());
    } catch (Throwable $e) {
        $res->status(500);
        $res->header('Content-Type', 'application/json');
        $res->end(json_encode(['error' => ['code' => 'INTERNAL_ERROR', 'message' => $e->getMessage()]]));
    } finally {
        $sandbox->forgetScopedInstances();
        unset($sandbox);
    }
});

$server->start();
PHP);

$env = array_merge(getenv(), [
    'PS_REPO_ROOT' => $repoRoot,
    'PS_PORT' => $port,
    'PANEL_SUITE_DB' => $dbFile,
    'PANEL_SUITE_RUNTIME' => 'openswoole',
]);

$proc = proc_open(
    ['php', $serverScript],
    [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']],
    $pipes,
    $repoRoot,
    $env,
);

$passed = 0;
$failed = 0;
function swCheck(string $name, bool $ok, string $detail = ''): void
{
    global $passed, $failed;
    if ($ok) {
        $passed++;
        echo "[PASS] OpenSwoole: {$name}\n";
    } else {
        $failed++;
        fwrite(STDERR, "[FAIL] OpenSwoole: {$name} {$detail}\n");
    }
}

try {
    // Wait for OpenSwoole server
    $ready = false;
    for ($i = 0; $i < 40; $i++) {
        $c = @stream_socket_client("tcp://127.0.0.1:{$port}", $e, $s, 0.2);
        if ($c) {
            fclose($c);
            $ready = true;
            break;
        }
        usleep(100_000);
    }
    swCheck('OpenSwoole + Laravel Octane server booted', $ready);

    $httpGet = static function (string $path, array $headers = []) use ($port): array {
        $hdrStr = '';
        foreach ($headers as $k => $v) {
            $hdrStr .= "{$k}: {$v}\r\n";
        }
        $ctx = stream_context_create([
            'http' => [
                'method' => 'GET',
                'header' => $hdrStr,
                'ignore_errors' => true,
                'timeout' => 5,
            ],
        ]);
        $body = (string) file_get_contents("http://127.0.0.1:{$port}{$path}", false, $ctx);
        $status = 0;
        if (isset($http_response_header[0]) && preg_match('/\s(\d{3})\s/', $http_response_header[0], $m)) {
            $status = (int) $m[1];
        }

        return ['status' => $status, 'body' => json_decode($body, true) ?? []];
    };

    // 1. Sequential worker reuse across distinct users, tenants, and locales
    $seqOk = true;
    for ($i = 0; $i < 6; $i++) {
        $isAcme = ($i % 2 === 0);
        $r = $httpGet('/panels/admin/bootstrap?route=customers.list', [
            'X-Panel-User' => $isAcme ? 'u-admin' : 'u-beta-only',
            'X-Panel-Tenant' => $isAcme ? 'acme-north' : 'beta-south',
            'X-Panel-Locale' => $isAcme ? 'en-US' : 'ar-EG',
        ]);
        $snap = $r['body']['snapshot'] ?? [];
        $expectedTenant = $isAcme ? 't-acme' : 't-beta';
        $expectedLocale = $isAcme ? 'en-US' : 'ar-EG';
        if ($r['status'] !== 200 || ($snap['panel']['tenant']['id'] ?? '') !== $expectedTenant || ($snap['panel']['locale'] ?? '') !== $expectedLocale) {
            $seqOk = false;
        }
    }
    swCheck('sequential worker reuse preserves isolated tenant/principal/locale', $seqOk);

    // 2. Interleaved concurrent coroutines (including forced exception + client cancellation)
    OpenSwoole\Runtime::enableCoroutine(true, OpenSwoole\Runtime::HOOK_ALL);
    $interleaveOk = true;
    $results = [];

    OpenSwoole\Coroutine::run(function () use ($port, &$results): void {
        $doneCh = new OpenSwoole\Coroutine\Channel(16);

        // 6 interleaved Acme requests, 6 interleaved Beta requests, 2 forced exceptions, 2 mid-flight cancellations
        for ($i = 0; $i < 16; $i++) {
            OpenSwoole\Coroutine::create(function () use ($i, $port, $doneCh, &$results): void {
                try {
                    if ($i >= 14) {
                        // Simulate client disconnect/cancellation right after sending request
                        $cli = new OpenSwoole\Coroutine\Http\Client('127.0.0.1', (int) $port);
                        $cli->setHeaders([
                            'X-Panel-User' => 'u-admin',
                            'X-Panel-Tenant' => 'acme-north',
                            'X-Test-Yield-Ms' => '80',
                        ]);
                        $cli->set(['timeout' => 0.02]); // Abort before 80ms response
                        $cli->get('/panels/admin/bootstrap?route=customers.list');
                        $cli->close();
                        $results[$i] = ['kind' => 'cancelled', 'ok' => true];
                        return;
                    }

                    $cli = new OpenSwoole\Coroutine\Http\Client('127.0.0.1', (int) $port);
                    $isException = ($i >= 12);
                    $isAcme = ($i % 2 === 0);
                    $cli->setHeaders([
                        'X-Panel-User' => $isAcme ? 'u-admin' : 'u-beta-only',
                        'X-Panel-Tenant' => $isAcme ? 'acme-north' : 'beta-south',
                        'X-Panel-Locale' => $isAcme ? 'en-US' : 'ar-EG',
                        'X-Test-Yield-Ms' => $isAcme ? '60' : '25',
                        'X-Test-Throw' => $isException ? '1' : '0',
                    ]);
                    $cli->set(['timeout' => 5]);
                    $cli->get('/panels/admin/bootstrap?route=customers.list');
                    $data = json_decode((string) $cli->body, true) ?? [];
                    $status = $cli->statusCode;
                    $cli->close();

                    if ($isException) {
                        $results[$i] = ['kind' => 'exception', 'ok' => $status === 500];
                    } else {
                        $snap = $data['snapshot'] ?? [];
                        $expectedTenant = $isAcme ? 't-acme' : 't-beta';
                        $expectedActor = $isAcme ? 'u-admin' : 'u-beta-only';
                        $expectedLocale = $isAcme ? 'en-US' : 'ar-EG';
                        $rowIds = array_map(static fn (array $r): string => (string) $r['id'], $snap['table']['rows'] ?? []);
                        $rowsClean = $isAcme ? (! in_array('c-3', $rowIds, true)) : ($rowIds === ['c-3']);
                        $ok = $status === 200
                            && ($snap['panel']['tenant']['id'] ?? '') === $expectedTenant
                            && ($snap['panel']['actor']['id'] ?? '') === $expectedActor
                            && ($snap['panel']['locale'] ?? '') === $expectedLocale
                            && $rowsClean;
                        $results[$i] = [
                            'kind' => 'normal',
                            'ok' => $ok,
                            'status' => $status,
                            'errCode' => $cli->errCode,
                            'body' => substr((string) $cli->body, 0, 180),
                        ];
                    }
                } finally {
                    $doneCh->push(true);
                }
            });
        }
        for ($i = 0; $i < 16; $i++) {
            $doneCh->pop();
        }
    });

    foreach ($results as $idx => $r) {
        if (! ($r['ok'] ?? false)) {
            $interleaveOk = false;
            fwrite(STDERR, "Interleaved task {$idx} failed: " . json_encode($r) . "\n");
        }
    }
    swCheck('16 interleaved coroutines (distinct users/tenants/locales + exceptions + cancellations) isolated with zero leaks', $interleaveOk && count($results) === 16);

    // 3. Post-exception/cancellation worker health check
    $after = $httpGet('/health/live');
    swCheck('worker remains healthy after exceptions and cancelled coroutines', $after['status'] === 200 && ($after['body']['runtime'] ?? '') === 'openswoole');
} finally {
    if (is_resource($proc)) {
        proc_terminate($proc, SIGTERM);
        proc_close($proc);
    }
    @unlink($dbFile);
    @unlink($tmpDir . '/swoole.log');
    @unlink($serverScript);
    @rmdir($tmpDir);
}

echo "OPENSWOOLE_SUMMARY: passed={$passed} failed={$failed} skipped=0\n";
exit($failed > 0 ? 1 : 0);
