<?php

declare(strict_types=1);

/**
 * M2 Mixed-Library React + Laravel Backend Server.
 * Supports reverse-proxy subpath deployment (PANEL_SUITE_BASE_PATH), strict CSP nonces,
 * localized input parsing, and mixed shadcn + MUI + 3P component schema projection.
 */

use App\M2Shared\M2PanelFactory;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Protocol\ProtocolException;

$repoRoot = dirname(__DIR__, 3);
require_once $repoRoot . '/vendor/autoload.php';
require_once $repoRoot . '/examples/html-nobundler-m2/M2PanelFactory.php';

$dbFile = getenv('PANEL_SUITE_DB') ?: (__DIR__ . '/../storage/database.sqlite');
$basePath = rtrim((string) (getenv('PANEL_SUITE_BASE_PATH') ?: '/admin-proxy'), '/');

$db = M2PanelFactory::connectSqlite($dbFile, $repoRoot);
$componentPreset = $_GET['preset'] ?? (getenv('PANEL_SUITE_COMPONENT_PRESET') ?: true);
$dispatcher = M2PanelFactory::dispatcher($db, withMixedComponents: $componentPreset);

$uriPath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');

$relPath = $uriPath;
if ($basePath !== '' && str_starts_with($uriPath, $basePath)) {
    $relPath = substr($uriPath, strlen($basePath)) ?: '/';
}

// Serve static SPA assets under subpath (React / Vue / Svelte / Angular)
$distDir = getenv('PANEL_SUITE_SPA_DIR') ?: (__DIR__ . '/dist');
if ($method === 'GET' && str_starts_with($relPath, '/assets/')) {
    $target = realpath($distDir . $relPath);
    if ($target !== false && str_starts_with($target, realpath($distDir) . '/') && is_file($target)) {
        $mime = str_ends_with($target, '.js') ? 'application/javascript; charset=utf-8' : (str_ends_with($target, '.css') ? 'text/css; charset=utf-8' : 'application/octet-stream');
        header('Content-Type: ' . $mime);
        readfile($target);
        exit;
    }
    http_response_code(404);
    exit;
}

if ($method === 'GET' && $relPath === '/health/live') {
    header('Content-Type: application/json');
    echo json_encode(['status' => 'ok', 'mode' => 'react-mixed-m2', 'base_path' => $basePath]);
    exit;
}

$buildCtx = static function () use ($db): RequestContext {
    $userId = (string) ($_SERVER['HTTP_X_PANEL_USER'] ?? $_GET['user'] ?? '');
    $tenantSlug = (string) ($_SERVER['HTTP_X_PANEL_TENANT'] ?? $_GET['tenant'] ?? '');
    $locale = (string) ($_SERVER['HTTP_X_PANEL_LOCALE'] ?? $_GET['locale'] ?? 'en-US');

    $u = $userId !== '' ? (array) $db->table('users')->where('id', '=', $userId)->first() : [];
    $t = $tenantSlug !== '' ? (array) $db->table('tenants')->where('slug', '=', $tenantSlug)->orWhere('id', '=', $tenantSlug)->first() : [];
    $roles = [];
    if ($u !== [] && $t !== []) {
        $roles = $db->table('memberships')
            ->where('tenant_id', '=', $t['id'])
            ->where('user_id', '=', $userId)
            ->pluck('role')
            ->map(static fn (mixed $r): string => (string) $r)
            ->all();
    }

    return new RequestContext(
        correlationId: 'm2-' . bin2hex(random_bytes(6)),
        panelId: 'admin',
        principal: $u !== [] ? new Principal((string) $u['id'], 'panel', 'users', $roles) : null,
        sessionId: 'm2-react-sess',
        tenant: $t !== [] ? new TenantContext((string) $t['id'], (string) $t['slug'], (string) $t['name'], (string) $t['default_currency']) : null,
        locale: $locale,
        timezone: 'America/New_York',
        currency: (string) ($t['default_currency'] ?? 'USD'),
    );
};

if ($method === 'GET' && $relPath === '/panels/admin/bootstrap') {
    header('Content-Type: application/json');
    try {
        $ctx = $buildCtx();
        $route = (string) ($_GET['route'] ?? 'customers.list');
        $recordId = isset($_GET['record_id']) && $_GET['record_id'] !== '' ? (string) $_GET['record_id'] : null;
        echo json_encode($dispatcher->bootstrap($ctx, $route, $recordId));
    } catch (ProtocolException $e) {
        http_response_code($e->errorCode->httpStatus());
        echo json_encode([
            'protocol_version' => '1.0.0',
            'request_id' => 'err',
            'instance_id' => 'err',
            'revision' => 0,
            'schema_definition_version' => '1.0.0',
            'sync_mode' => 'noop',
            'validation_errors' => $e->validationErrors,
            'server_mutations' => [],
            'effects' => [],
            'error' => ['code' => $e->errorCode->value, 'message' => $e->getMessage(), 'retryable' => $e->errorCode->isRetryable()],
        ]);
    }
    exit;
}

if ($method === 'POST' && $relPath === '/panels/admin/intents') {
    header('Content-Type: application/json');
    $req = json_decode((string) file_get_contents('php://input'), true);
    try {
        $ctx = $buildCtx();
        echo json_encode($dispatcher->dispatch($ctx, is_array($req) ? $req : []));
    } catch (ProtocolException $e) {
        http_response_code($e->errorCode->httpStatus());
        echo json_encode([
            'protocol_version' => '1.0.0',
            'request_id' => (string) ($req['request_id'] ?? 'err'),
            'instance_id' => (string) ($req['instance_id'] ?? 'err'),
            'revision' => 0,
            'schema_definition_version' => '1.0.0',
            'sync_mode' => 'noop',
            'validation_errors' => $e->validationErrors,
            'server_mutations' => [],
            'effects' => [],
            'error' => ['code' => $e->errorCode->value, 'message' => $e->getMessage(), 'retryable' => $e->errorCode->isRetryable()],
        ]);
    }
    exit;
}

// Serve SPA index.html with injected per-request CSP nonce and subpath
$nonce = base64_encode(random_bytes(16));
header("Content-Security-Policy: default-src 'self'; script-src 'self' 'nonce-{$nonce}'; style-src 'self' 'nonce-{$nonce}'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
header('Content-Type: text/html; charset=utf-8');

$html = (string) file_get_contents($distDir . '/index.html');
$html = str_replace('__PS_CSP_NONCE__', htmlspecialchars($nonce, ENT_QUOTES, 'UTF-8'), $html);
$html = str_replace('__PS_BASE_PATH__', htmlspecialchars($basePath, ENT_QUOTES, 'UTF-8'), $html);
$html = str_replace(['./assets/', 'src="/assets/', 'href="/assets/'], [$basePath . '/assets/', 'src="' . $basePath . '/assets/', 'href="' . $basePath . '/assets/'], $html);
$html = str_replace('<script type="module"', '<script type="module" nonce="' . htmlspecialchars($nonce, ENT_QUOTES, 'UTF-8') . '"', $html);
echo $html;
