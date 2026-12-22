<?php

declare(strict_types=1);

/**
 * Real PHP-FPM 8.4 FastCGI M1 runtime gate.
 * Boots /usr/sbin/php-fpm8.4 with a dedicated test pool and sends real FastCGI requests
 * over TCP to examples/laravel-react-m1/public/index.php backed by SQLite.
 */

$repoRoot = dirname(__DIR__, 2);
$tmpDir = sys_get_temp_dir() . '/ps-fpm-gate-' . bin2hex(random_bytes(4));
mkdir($tmpDir, 0775, true);

$dbFile = $tmpDir . '/fpm.sqlite';
$sock = @stream_socket_server('tcp://127.0.0.1:0', $errno, $errstr);
if (! $sock) {
    fwrite(STDERR, "Failed to allocate ephemeral port: {$errstr}\n");
    exit(1);
}
$addr = stream_socket_get_name($sock, false);
fclose($sock);
[, $port] = explode(':', $addr);

$fpmConf = $tmpDir . '/php-fpm.conf';
$pidFile = $tmpDir . '/php-fpm.pid';
$errLog = $tmpDir . '/php-fpm.log';
$entryScript = $repoRoot . '/examples/laravel-react-m1/public/index.php';

file_put_contents($fpmConf, <<<CONF
[global]
pid = {$pidFile}
error_log = {$errLog}
daemonize = no

[www]
listen = 127.0.0.1:{$port}
pm = static
pm.max_children = 2
clear_env = no
CONF);

$env = array_merge(getenv(), [
    'PANEL_SUITE_DB' => $dbFile,
    'PANEL_SUITE_RUNTIME' => 'php-fpm',
]);

$proc = proc_open(
    ['/usr/sbin/php-fpm8.4', '--nodaemonize', '--fpm-config', $fpmConf],
    [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']],
    $pipes,
    $repoRoot,
    $env,
);

if (! is_resource($proc)) {
    fwrite(STDERR, "Failed to start php-fpm8.4\n");
    exit(1);
}

function fcgiRecord(int $type, int $reqId, string $content): string
{
    $len = strlen($content);
    $padLen = (8 - ($len % 8)) % 8;

    return pack('CCnnCC', 1, $type, $reqId, $len, $padLen, 0) . $content . str_repeat("\0", $padLen);
}

function fcgiNvPair(string $name, string $value): string
{
    $nLen = strlen($name);
    $vLen = strlen($value);
    $out = $nLen < 128 ? chr($nLen) : pack('N', $nLen | 0x80000000);
    $out .= $vLen < 128 ? chr($vLen) : pack('N', $vLen | 0x80000000);

    return $out . $name . $value;
}

/**
 * @param  array<string, string>  $headers
 * @return array{status: int, body: string}
 */
function fcgiRequest(string $host, int $port, string $script, string $method, string $uri, array $headers = [], string $body = ''): array
{
    $fp = @stream_socket_client("tcp://{$host}:{$port}", $errno, $errstr, 5);
    if (! $fp) {
        throw new RuntimeException("FastCGI connect failed: {$errstr}");
    }

    [$path, $query] = array_pad(explode('?', $uri, 2), 2, '');
    $params = [
        'GATEWAY_INTERFACE' => 'FastCGI/1.1',
        'REQUEST_METHOD' => $method,
        'SCRIPT_FILENAME' => $script,
        'SCRIPT_NAME' => '/index.php',
        'REQUEST_URI' => $uri,
        'DOCUMENT_URI' => $path,
        'QUERY_STRING' => $query,
        'SERVER_PROTOCOL' => 'HTTP/1.1',
        'REMOTE_ADDR' => '127.0.0.1',
        'REMOTE_PORT' => '12345',
        'SERVER_ADDR' => '127.0.0.1',
        'SERVER_PORT' => (string) $port,
        'SERVER_NAME' => 'localhost',
        'HTTP_HOST' => "localhost:{$port}",
        'CONTENT_TYPE' => 'application/json',
        'CONTENT_LENGTH' => (string) strlen($body),
    ];
    foreach ($headers as $k => $v) {
        $params['HTTP_' . strtoupper(str_replace('-', '_', $k))] = $v;
    }

    $nv = '';
    foreach ($params as $k => $v) {
        $nv .= fcgiNvPair($k, $v);
    }

    $reqId = 1;
    $pkt = fcgiRecord(1, $reqId, pack('nCx5', 1, 0)); // FCGI_BEGIN_REQUEST (Responder)
    $pkt .= fcgiRecord(4, $reqId, $nv);               // FCGI_PARAMS
    $pkt .= fcgiRecord(4, $reqId, '');
    if ($body !== '') {
        $pkt .= fcgiRecord(5, $reqId, $body);         // FCGI_STDIN
    }
    $pkt .= fcgiRecord(5, $reqId, '');

    fwrite($fp, $pkt);

    $stdout = '';
    $stderr = '';
    while (! feof($fp)) {
        $hdr = fread($fp, 8);
        if ($hdr === false || strlen($hdr) < 8) {
            break;
        }
        $meta = unpack('Cver/Ctype/nreqId/nlen/Cpad/Cres', $hdr);
        $content = $meta['len'] > 0 ? stream_get_contents($fp, $meta['len']) : '';
        if ($meta['pad'] > 0) {
            stream_get_contents($fp, $meta['pad']);
        }
        if ($meta['type'] === 6) {
            $stdout .= $content;
        } elseif ($meta['type'] === 7) {
            $stderr .= $content;
        } elseif ($meta['type'] === 3) {
            break;
        }
    }
    fclose($fp);

    if ($stderr !== '') {
        throw new RuntimeException("FastCGI stderr: {$stderr}");
    }

    [$rawHeaders, $rawBody] = explode("\r\n\r\n", $stdout, 2);
    $status = 200;
    if (preg_match('/^Status:\s*(\d+)/mi', $rawHeaders, $m)) {
        $status = (int) $m[1];
    }

    return ['status' => $status, 'body' => $rawBody];
}

$passed = 0;
$failed = 0;

function check(string $name, bool $cond, string $detail = ''): void
{
    global $passed, $failed;
    if ($cond) {
        $passed++;
        echo "[PASS] FPM-8.4: {$name}\n";
    } else {
        $failed++;
        fwrite(STDERR, "[FAIL] FPM-8.4: {$name} {$detail}\n");
    }
}

try {
    // Wait for FPM TCP listener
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
    check('php-fpm8.4 master booted and accepting FastCGI connections', $ready);

    // 1. Health & capabilities
    $live = fcgiRequest('127.0.0.1', (int) $port, $entryScript, 'GET', '/health/live');
    $liveJson = json_decode($live['body'], true);
    check('health/live reports php-fpm', $live['status'] === 200 && ($liveJson['runtime'] ?? '') === 'php-fpm');

    $readyRes = fcgiRequest('127.0.0.1', (int) $port, $entryScript, 'GET', '/health/ready');
    check('health/ready reports 200', $readyRes['status'] === 200, "got {$readyRes['status']}: {$readyRes['body']}");

    // 2. Bootstrap & create customer with dependent field
    $boot = fcgiRequest('127.0.0.1', (int) $port, $entryScript, 'GET', '/panels/admin/bootstrap?route=customers.create', [
        'X-Panel-User' => 'u-admin',
        'X-Panel-Tenant' => 'acme-north',
    ]);
    $bootJson = json_decode($boot['body'], true);
    $instId = $bootJson['instance_id'] ?? '';
    check('bootstrap customers.create returns revision 1', $boot['status'] === 200 && ($bootJson['revision'] ?? 0) === 1 && $instId !== '', "got {$boot['status']}: {$boot['body']}");

    $fieldUp = fcgiRequest('127.0.0.1', (int) $port, $entryScript, 'POST', '/panels/admin/intents', [
        'X-Panel-User' => 'u-admin',
        'X-Panel-Tenant' => 'acme-north',
    ], json_encode([
        'protocol_version' => '1.0.0',
        'request_id' => 'fpm-req-1',
        'panel_id' => 'admin',
        'instance_id' => $instId,
        'schema_definition_version' => '1.0.0',
        'base_revision' => 1,
        'operation' => 'field.update',
        'target_id' => 'form/country_code',
        'edit_seq' => 1,
        'payload' => ['value' => 'DE'],
    ], JSON_THROW_ON_ERROR));
    $fieldJson = json_decode($fieldUp['body'], true);
    check('dependent field.update updates notes via Set', $fieldUp['status'] === 200 && ($fieldJson['revision'] ?? 0) === 2 && ! empty($fieldJson['server_mutations']));

    // 3. Stale revision rejection
    $stale = fcgiRequest('127.0.0.1', (int) $port, $entryScript, 'POST', '/panels/admin/intents', [
        'X-Panel-User' => 'u-admin',
        'X-Panel-Tenant' => 'acme-north',
    ], json_encode([
        'protocol_version' => '1.0.0',
        'request_id' => 'fpm-req-stale',
        'panel_id' => 'admin',
        'instance_id' => $instId,
        'schema_definition_version' => '1.0.0',
        'base_revision' => 1,
        'operation' => 'field.update',
        'target_id' => 'form/name',
        'payload' => ['value' => 'Stale'],
    ], JSON_THROW_ON_ERROR));
    $staleJson = json_decode($stale['body'], true);
    check('stale revision returns 409 REVISION_CONFLICT', $stale['status'] === 409 && ($staleJson['error']['code'] ?? '') === 'REVISION_CONFLICT');

    // 4. Create customer + idempotent replay
    $createPayload = json_encode([
        'protocol_version' => '1.0.0',
        'request_id' => 'fpm-req-create',
        'panel_id' => 'admin',
        'instance_id' => $instId,
        'schema_definition_version' => '1.0.0',
        'base_revision' => 2,
        'operation' => 'action.call',
        'target_id' => 'page/actions/create',
        'idempotency_key' => 'fpm-idem-create-1',
        'payload' => [
            'data' => [
                'name' => 'FPM Customer',
                'email' => 'fpm@example.test',
                'country_code' => 'DE',
                'credit_limit' => '250.00',
            ],
        ],
    ], JSON_THROW_ON_ERROR);

    $created = fcgiRequest('127.0.0.1', (int) $port, $entryScript, 'POST', '/panels/admin/intents', [
        'X-Panel-User' => 'u-admin',
        'X-Panel-Tenant' => 'acme-north',
    ], $createPayload);
    $replay = fcgiRequest('127.0.0.1', (int) $port, $entryScript, 'POST', '/panels/admin/intents', [
        'X-Panel-User' => 'u-admin',
        'X-Panel-Tenant' => 'acme-north',
    ], str_replace('"base_revision":2', '"base_revision":3', $createPayload));

    check('action.call create + idempotent replay succeed', $created['status'] === 200 && $replay['status'] === 200);

    // 5. Cross-tenant denial & worker reuse with u-beta-only
    $denied = fcgiRequest('127.0.0.1', (int) $port, $entryScript, 'GET', '/panels/admin/bootstrap?route=customers.list', [
        'X-Panel-User' => 'u-beta-only',
        'X-Panel-Tenant' => 'acme-north',
    ]);
    check('cross-tenant bootstrap denied 403', $denied['status'] === 403);

    $betaOk = fcgiRequest('127.0.0.1', (int) $port, $entryScript, 'GET', '/panels/admin/bootstrap?route=customers.list', [
        'X-Panel-User' => 'u-beta-only',
        'X-Panel-Tenant' => 'beta-south',
    ]);
    $betaJson = json_decode($betaOk['body'], true);
    check('worker reuse for u-beta-only returns strictly t-beta c-3', $betaOk['status'] === 200 && count($betaJson['snapshot']['table']['rows'] ?? []) === 1 && ($betaJson['snapshot']['table']['rows'][0]['id'] ?? '') === 'c-3');
} finally {
    proc_terminate($proc, SIGTERM);
    proc_close($proc);
    @unlink($dbFile);
    @unlink($fpmConf);
    @unlink($pidFile);
    @unlink($errLog);
    @rmdir($tmpDir);
}

echo "FPM_SUMMARY: passed={$passed} failed={$failed} skipped=0\n";
exit($failed > 0 ? 1 : 0);
