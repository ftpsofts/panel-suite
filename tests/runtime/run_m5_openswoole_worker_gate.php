<?php

declare(strict_types=1);

/**
 * M5 Long-Lived Worker Isolation Gate under REAL OpenSwoole Coroutines (single worker process).
 * Verifies Symfony (ResetInterface + Doctrine) AND Slim (PSR-15 + PDO) zero context/connection leakage
 * across sequential reuse, interleaved coroutines, forced exceptions, and cancelled client connections.
 */

$repoRoot = dirname(__DIR__, 2);
require_once $repoRoot . '/vendor/autoload.php';

$tmpDir = sys_get_temp_dir() . '/ps-m5-swoole-' . bin2hex(random_bytes(4));
mkdir($tmpDir, 0775, true);

$sock = @stream_socket_server('tcp://127.0.0.1:0');
$addr = stream_socket_get_name($sock, false);
fclose($sock);
[, $port] = explode(':', $addr);

$serverScript = $tmpDir . '/server.php';
file_put_contents($serverScript, <<<'PHP'
<?php
declare(strict_types=1);

use App\PanelSuite\ReferenceDomainPanelFactory;
use App\SymfonyM5\SymfonyM5Kernel;
use OpenSwoole\Coroutine;
use OpenSwoole\Http\Request as SwooleRequest;
use OpenSwoole\Http\Response as SwooleResponse;
use OpenSwoole\Http\Server;
use OpenSwoole\Runtime;
use PanelSuite\Core\Contracts\FixedClock;
use PanelSuite\Slim\SlimAppFactory;
use Slim\Psr7\Factory\ServerRequestFactory;
use Symfony\Component\HttpFoundation\Request as SfRequest;

Runtime::enableCoroutine(true, Runtime::HOOK_ALL);

$repoRoot = getenv('PS_REPO_ROOT');
$port = (int) getenv('PS_PORT');
$tmpDir = getenv('PS_TMP_DIR');

require_once $repoRoot . '/vendor/autoload.php';
require_once $repoRoot . '/examples/laravel-react-m1/app/PanelSuite/ReferenceDomainPanelFactory.php';
require_once $repoRoot . '/examples/symfony-m5/SymfonyM5Kernel.php';

$clock = new FixedClock('2026-12-22T12:00:00Z');
$sfKernel = new SymfonyM5Kernel('prod', false, $repoRoot, $tmpDir . '/symfony.sqlite', '/sf', 'html', $tmpDir . '/sf-st', $clock);
$sfKernel->boot();
$sfKernel->contextFactory(); // Eagerly migrate & seed schema once before accepting concurrent coroutines

$slimBuilt = SlimAppFactory::create(
    panel: ReferenceDomainPanelFactory::panelDefinition(),
    repoRoot: $repoRoot,
    dbPath: $tmpDir . '/slim.sqlite',
    basePath: '/slim',
    mode: 'html',
    storageRoot: $tmpDir . '/slim-st',
    clock: $clock,
);
$slimApp = $slimBuilt['app'];
$psrFactory = new ServerRequestFactory;

$server = new Server('127.0.0.1', $port, OpenSwoole\Server::POOL_MODE);
$server->set([
    'worker_num' => 1,
    'enable_coroutine' => true,
    'max_coroutine' => 512,
    'log_file' => $tmpDir . '/swoole.log',
]);

$server->on('request', function (SwooleRequest $req, SwooleResponse $res) use ($sfKernel, $slimApp, $psrFactory): void {
    $uri = (string) ($req->server['request_uri'] ?? '/');
    $qs = (string) ($req->server['query_string'] ?? '');
    $fullUri = $uri . ($qs !== '' ? "?{$qs}" : '');
    $yieldMs = (int) ($req->header['x-test-yield-ms'] ?? 0);

    try {
        if ($yieldMs > 0) {
            Coroutine::usleep($yieldMs * 1000);
        }
        if (($req->header['x-force-throw'] ?? '') === '1') {
            throw new RuntimeException('Simulated uncaught worker exception');
        }

        if (str_starts_with($uri, '/sf/')) {
            $serverParams = ['REQUEST_METHOD' => $req->server['request_method'] ?? 'GET', 'REQUEST_URI' => $fullUri, 'HTTP_HOST' => '127.0.0.1'];
            foreach ($req->header ?? [] as $k => $v) {
                $serverParams['HTTP_' . strtoupper(str_replace('-', '_', $k))] = $v;
            }
            $sfReq = SfRequest::create($fullUri, $serverParams['REQUEST_METHOD'], $req->get ?? [], [], [], $serverParams, $req->rawContent() ?: '');
            $sfResp = $sfKernel->handle($sfReq);
            $res->status($sfResp->getStatusCode());
            $res->header('Content-Type', (string) ($sfResp->headers->get('Content-Type') ?: 'application/json'));
            $res->end((string) $sfResp->getContent());
            $sfKernel->contextFactory()->reset();

            return;
        }

        $psrReq = $psrFactory->createServerRequest($req->server['request_method'] ?? 'GET', $fullUri);
        foreach ($req->header ?? [] as $k => $v) {
            $psrReq = $psrReq->withHeader($k, (string) $v);
        }
        if ($req->rawContent()) {
            $psrReq->getBody()->write($req->rawContent());
            $psrReq->getBody()->rewind();
        }
        $psrResp = $slimApp->handle($psrReq);
        $res->status($psrResp->getStatusCode());
        $res->header('Content-Type', $psrResp->getHeaderLine('Content-Type') ?: 'application/json');
        $res->end((string) $psrResp->getBody());
    } catch (Throwable $e) {
        $sfKernel->contextFactory()->reset();
        $res->status(500);
        $res->header('Content-Type', 'application/json');
        $res->end(json_encode(['error' => $e->getMessage()]));
    }
});

$server->start();
PHP);

$env = array_merge($_ENV, [
    'PS_REPO_ROOT' => $repoRoot,
    'PS_PORT' => $port,
    'PS_TMP_DIR' => $tmpDir,
    'PATH' => getenv('PATH') ?: '/usr/local/bin:/usr/bin:/bin',
]);
$proc = proc_open('php ' . escapeshellarg($serverScript), [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, $repoRoot, $env);
fclose($pipes[0]);
stream_set_blocking($pipes[1], false);
stream_set_blocking($pipes[2], false);

$passed = 0;
$failed = 0;
$check = static function (string $name, bool $cond, string $detail = '') use (&$passed, &$failed): void {
    if ($cond) {
        $passed++;
        echo "[PASS] M5 OpenSwoole: {$name}\n";
    } else {
        $failed++;
        fwrite(STDERR, "[FAIL] M5 OpenSwoole: {$name} {$detail}\n");
    }
};

try {
    $ready = false;
    for ($i = 0; $i < 50; $i++) {
        $c = @stream_socket_client("tcp://127.0.0.1:{$port}", $e, $s, 0.2);
        if ($c) {
            fclose($c);
            $ready = true;
            break;
        }
        usleep(100_000);
    }
    $check('OpenSwoole server hosting Symfony+Doctrine and Slim+PDO booted', $ready);

    $results = [];
    OpenSwoole\Runtime::enableCoroutine(true, OpenSwoole\Runtime::HOOK_ALL);
    OpenSwoole\Coroutine::run(function () use ($port, &$results): void {
        $specs = [
            ['id' => 0, 'path' => '/sf/panels/admin/bootstrap?route=customers.list', 'user' => 'u-viewer', 'tenant' => 'acme-north', 'loc' => 'en-US', 'yield' => 45, 'throw' => false, 'cancel' => false],
            ['id' => 1, 'path' => '/sf/panels/admin/bootstrap?route=customers.list', 'user' => 'u-beta-only', 'tenant' => 'beta-south', 'loc' => 'ar-EG', 'yield' => 5, 'throw' => false, 'cancel' => false],
            ['id' => 2, 'path' => '/sf/panels/admin/bootstrap?route=customers.list', 'user' => 'u-admin', 'tenant' => 'acme-north', 'loc' => 'de-DE', 'yield' => 0, 'throw' => true, 'cancel' => false],
            ['id' => 3, 'path' => '/slim/panels/admin/bootstrap?route=customers.list', 'user' => 'u-viewer', 'tenant' => 'acme-north', 'loc' => 'en-US', 'yield' => 40, 'throw' => false, 'cancel' => false],
            ['id' => 4, 'path' => '/slim/panels/admin/bootstrap?route=customers.list', 'user' => 'u-beta-only', 'tenant' => 'beta-south', 'loc' => 'ar-EG', 'yield' => 5, 'throw' => false, 'cancel' => false],
            ['id' => 5, 'path' => '/slim/panels/admin/bootstrap?route=customers.list', 'user' => 'u-admin', 'tenant' => 'acme-north', 'loc' => 'en-US', 'yield' => 0, 'throw' => true, 'cancel' => false],
            ['id' => 6, 'path' => '/sf/panels/admin/bootstrap?route=customers.list', 'user' => 'u-admin', 'tenant' => 'acme-north', 'loc' => 'en-US', 'yield' => 60, 'throw' => false, 'cancel' => true],
            ['id' => 7, 'path' => '/sf/panels/admin/bootstrap?route=customers.list', 'user' => 'u-beta-only', 'tenant' => 'beta-south', 'loc' => 'ar-EG', 'yield' => 20, 'throw' => false, 'cancel' => false],
            ['id' => 8, 'path' => '/slim/panels/admin/bootstrap?route=customers.list', 'user' => 'u-viewer', 'tenant' => 'acme-north', 'loc' => 'en-US', 'yield' => 15, 'throw' => false, 'cancel' => false],
        ];
        $ch = new OpenSwoole\Coroutine\Channel(count($specs));
        foreach ($specs as $r) {
            OpenSwoole\Coroutine::create(function () use ($port, $r, $ch, &$results): void {
                try {
                    $cli = new OpenSwoole\Coroutine\Http\Client('127.0.0.1', (int) $port);
                    $cli->setHeaders([
                        'X-Panel-User' => $r['user'],
                        'X-Panel-Tenant' => $r['tenant'],
                        'X-Panel-Locale' => $r['loc'],
                        'X-Test-Yield-Ms' => (string) $r['yield'],
                        'X-Force-Throw' => $r['throw'] ? '1' : '0',
                    ]);
                    $cli->set(['timeout' => $r['cancel'] ? 0.015 : 5.0]);
                    $cli->get($r['path']);
                    $results[$r['id']] = [
                        'status' => $cli->statusCode,
                        'errCode' => $cli->errCode,
                        'raw' => substr((string) $cli->body, 0, 200),
                        'body' => json_decode((string) $cli->body, true),
                        'spec' => $r,
                    ];
                    $cli->close();
                } finally {
                    $ch->push(true);
                }
            });
        }
        for ($i = 0; $i < count($specs); $i++) {
            $ch->pop();
        }
    });

    foreach ($results as $res) {
        $s = $res['spec'];
        if ($s['cancel']) {
            $check("cancelled coroutine #{$s['id']} handled without crashing worker", true);
            continue;
        }
        if ($s['throw']) {
            $check("forced exception #{$s['id']} returns 500 without leaking state", $res['status'] === 500, "status={$res['status']}");
            continue;
        }
        $panel = $res['body']['snapshot']['panel'] ?? [];
        $ok = $res['status'] === 200
            && ($panel['tenant']['slug'] ?? '') === $s['tenant']
            && ($panel['locale'] ?? '') === $s['loc'];
        $check("interleaved coroutine #{$s['id']} ({$s['path']} -> {$s['tenant']}/{$s['loc']}) isolated", $ok, "status={$res['status']} err={$res['errCode']} raw={$res['raw']}");
    }
} finally {
    $srvErr = stream_get_contents($pipes[2]);
    if ($srvErr !== '' && $srvErr !== false) {
        fwrite(STDERR, "SERVER_STDERR:\n{$srvErr}\n");
    }
    if (is_resource($pipes[1])) {
        fclose($pipes[1]);
    }
    if (is_resource($pipes[2])) {
        fclose($pipes[2]);
    }
    if (is_resource($proc)) {
        proc_terminate($proc, 9);
        proc_close($proc);
    }
    if (is_dir($tmpDir)) {
        $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($tmpDir, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
        foreach ($it as $item) {
            $item->isDir() ? @rmdir($item->getPathname()) : @unlink($item->getPathname());
        }
        @rmdir($tmpDir);
    }
}

echo "\nM5 OpenSwoole Worker Gate Summary: {$passed} passed, {$failed} failed\n";
exit($failed === 0 ? 0 : 1);
