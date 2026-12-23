<?php

declare(strict_types=1);

/**
 * M2 No-Bundler HTML Server (Zero consumer bundler / zero Node runtime required).
 * Supports reverse-proxy subpath deployment (PANEL_SUITE_BASE_PATH), strict CSP without unsafe-eval,
 * CSRF enforcement, native HTML POST fallback, and progressive enhancement via @ftpsofts/panel-suite-ui-html.
 */

use App\M2Shared\M2PanelFactory;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\RenderHtml\HtmlPanelRenderer;

$repoRoot = dirname(__DIR__, 2);
require_once $repoRoot . '/vendor/autoload.php';
require_once __DIR__ . '/M2PanelFactory.php';

$dbFile = getenv('PANEL_SUITE_DB') ?: (__DIR__ . '/storage/database.sqlite');
$basePath = rtrim((string) (getenv('PANEL_SUITE_BASE_PATH') ?: '/admin-proxy'), '/');
$csrfSecret = 'm2-html-csrf-token-static-for-test-session';

$db = M2PanelFactory::connectSqlite($dbFile, $repoRoot);
$dispatcher = M2PanelFactory::dispatcher($db, withMixedComponents: false);
$renderer = new HtmlPanelRenderer;

$uriPath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');

// Strip reverse-proxy subpath prefix
$relPath = $uriPath;
if ($basePath !== '' && str_starts_with($uriPath, $basePath)) {
    $relPath = substr($uriPath, strlen($basePath)) ?: '/';
}

// Serve prebuilt @ftpsofts/panel-suite-ui-html static assets without consumer bundler
if ($method === 'GET' && $relPath === '/assets/panel-suite-html.min.js') {
    header('Content-Type: application/javascript; charset=utf-8');
    header('Cache-Control: public, max-age=3600');
    readfile($repoRoot . '/packages/ui-html/dist/panel-suite-html.min.js');
    exit;
}
if ($method === 'GET' && $relPath === '/assets/panel-suite-html.css') {
    header('Content-Type: text/css; charset=utf-8');
    header('Cache-Control: public, max-age=3600');
    readfile($repoRoot . '/packages/ui-html/dist/panel-suite-html.css');
    exit;
}
if ($method === 'GET' && $relPath === '/health/live') {
    header('Content-Type: application/json');
    echo json_encode(['status' => 'ok', 'mode' => 'html-nobundler', 'base_path' => $basePath]);
    exit;
}

$cspNonce = base64_encode(random_bytes(16));
header("Content-Security-Policy: default-src 'self'; script-src 'self' 'nonce-{$cspNonce}'; style-src 'self' 'nonce-{$cspNonce}'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
header('X-Content-Type-Options: nosniff');

$buildCtx = static function (string $userId, string $tenantSlug, string $locale) use ($db): RequestContext {
    $u = (array) $db->table('users')->where('id', '=', $userId)->first();
    $t = (array) $db->table('tenants')->where('slug', '=', $tenantSlug)->orWhere('id', '=', $tenantSlug)->first();
    $roles = [];
    if ($t !== []) {
        $roles = $db->table('memberships')
            ->where('tenant_id', '=', $t['id'])
            ->where('user_id', '=', $userId)
            ->pluck('role')
            ->map(static fn (mixed $r): string => (string) $r)
            ->all();
    }

    return new RequestContext(
        correlationId: 'html-' . bin2hex(random_bytes(6)),
        panelId: 'admin',
        principal: $u !== [] ? new Principal((string) $u['id'], 'panel', 'users', $roles) : null,
        sessionId: 'html-session-1',
        tenant: $t !== [] ? new TenantContext((string) $t['id'], (string) $t['slug'], (string) $t['name'], (string) $t['default_currency']) : null,
        locale: $locale,
        timezone: 'America/New_York',
        currency: (string) ($t['default_currency'] ?? 'USD'),
    );
};

if ($method === 'GET' && $relPath === '/panels/admin/bootstrap') {
    header('Content-Type: application/json');
    $user = (string) ($_SERVER['HTTP_X_PANEL_USER'] ?? $_GET['user'] ?? '');
    $tenant = (string) ($_SERVER['HTTP_X_PANEL_TENANT'] ?? $_GET['tenant'] ?? '');
    $locale = (string) ($_SERVER['HTTP_X_PANEL_LOCALE'] ?? $_GET['locale'] ?? 'en-US');
    $route = (string) ($_GET['route'] ?? 'customers.list');
    $recordId = isset($_GET['record_id']) && $_GET['record_id'] !== '' ? (string) $_GET['record_id'] : null;
    try {
        echo json_encode($dispatcher->bootstrap($buildCtx($user, $tenant, $locale), $route, $recordId));
    } catch (ProtocolException $e) {
        http_response_code($e->errorCode->httpStatus());
        echo json_encode(['error' => ['code' => $e->errorCode->value, 'message' => $e->getMessage()]]);
    }
    exit;
}

// JSON / Fragment intent endpoint used by @ftpsofts/panel-suite-ui-html progressive enhancement
if ($method === 'POST' && $relPath === '/panels/admin/intents') {
    $raw = (string) file_get_contents('php://input');
    $req = json_decode($raw, true);
    $user = $_SERVER['HTTP_X_PANEL_USER'] ?? 'u-admin';
    $tenant = $_SERVER['HTTP_X_PANEL_TENANT'] ?? 'acme-north';
    $locale = $_SERVER['HTTP_X_PANEL_LOCALE'] ?? 'en-US';
    $csrf = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? '';

    if (! hash_equals($csrfSecret, $csrf)) {
        http_response_code(403);
        echo '<div class="ps-alert ps-alert-error" role="alert">Invalid CSRF token.</div>';
        exit;
    }

    $ctx = $buildCtx($user, $tenant, $locale);
    $wantsFragment = ($_SERVER['HTTP_X_PANEL_HTML_FRAGMENT'] ?? '') === '1';

    try {
        $res = $dispatcher->dispatch($ctx, is_array($req) ? $req : []);
        if (! $wantsFragment) {
            header('Content-Type: application/json');
            echo json_encode($res);
            exit;
        }
        // Re-fetch authoritative snapshot for HTML fragment rendering
        $resync = $dispatcher->dispatch($ctx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'frag-' . bin2hex(random_bytes(4)),
            'panel_id' => 'admin',
            'instance_id' => $res['instance_id'],
            'schema_definition_version' => '1.0.0',
            'base_revision' => $res['revision'],
            'operation' => 'resync',
            'target_id' => 'panel/resync',
            'payload' => [],
        ]);
        $resync['validation_errors'] = $res['validation_errors'] ?? [];
        $resync['effects'] = $res['effects'] ?? [];

        header('Content-Type: text/html; charset=utf-8');
        echo $renderer->renderPanelFragment($resync, [
            'basePath' => $basePath,
            'csrfToken' => $csrfSecret,
            'user' => $user,
            'tenant' => $tenant,
            'locale' => $locale,
        ]);
    } catch (ProtocolException $e) {
        http_response_code($e->errorCode->httpStatus());
        if (! $wantsFragment) {
            header('Content-Type: application/json');
            echo json_encode(['error' => ['code' => $e->errorCode->value, 'message' => $e->getMessage()]]);
            exit;
        }
        echo '<div id="ps-html-root" class="ps-shell"><main class="ps-main"><div class="ps-alert ps-alert-error" role="alert" data-testid="error-banner"><strong>'
            . HtmlPanelRenderer::e($e->errorCode->value) . ':</strong> ' . HtmlPanelRenderer::e($e->getMessage())
            . '</div></main></div>';
    }
    exit;
}

// Native HTML POST fallback (works cleanly with JS disabled)
if ($method === 'POST' && ($relPath === '/html/submit' || $relPath === '/html/delete')) {
    $csrf = (string) ($_POST['_csrf'] ?? '');
    if (! hash_equals($csrfSecret, $csrf)) {
        http_response_code(403);
        echo 'Invalid CSRF token';
        exit;
    }
    $user = (string) ($_POST['_user'] ?? 'u-admin');
    $tenant = (string) ($_POST['_tenant'] ?? 'acme-north');
    $locale = (string) ($_POST['_locale'] ?? 'en-US');
    $instanceId = (string) ($_POST['_instance_id'] ?? '');
    $revision = (int) ($_POST['_revision'] ?? 0);
    $targetId = $relPath === '/html/delete' ? 'page/actions/delete' : (string) ($_POST['_target_id'] ?? 'page/actions/save');
    $data = is_array($_POST['data'] ?? null) ? $_POST['data'] : [];

    $ctx = $buildCtx($user, $tenant, $locale);
    $res = $dispatcher->dispatch($ctx, [
        'protocol_version' => '1.0.0',
        'request_id' => 'native-post-' . bin2hex(random_bytes(4)),
        'panel_id' => 'admin',
        'instance_id' => $instanceId,
        'schema_definition_version' => '1.0.0',
        'base_revision' => $revision,
        'operation' => 'action.call',
        'target_id' => $targetId,
        'idempotency_key' => 'native-idem-' . bin2hex(random_bytes(6)),
        'payload' => ['data' => $data],
    ]);

    $resync = $dispatcher->dispatch($ctx, [
        'protocol_version' => '1.0.0',
        'request_id' => 'native-resync',
        'panel_id' => 'admin',
        'instance_id' => $instanceId,
        'schema_definition_version' => '1.0.0',
        'base_revision' => $res['revision'],
        'operation' => 'resync',
        'target_id' => 'panel/resync',
        'payload' => [],
    ]);
    $resync['validation_errors'] = $res['validation_errors'] ?? [];
    $resync['effects'] = $res['effects'] ?? [];

    header('Content-Type: text/html; charset=utf-8');
    echo $renderer->renderDocument($resync, [
        'basePath' => $basePath,
        'assetBaseUrl' => $basePath . '/assets',
        'csrfToken' => $csrfSecret,
        'cspNonce' => $cspNonce,
        'user' => $user,
        'tenant' => $tenant,
        'locale' => $locale,
    ]);
    exit;
}

// Initial HTML GET document
$user = (string) ($_GET['user'] ?? 'u-admin');
$tenant = (string) ($_GET['tenant'] ?? 'acme-north');
$locale = (string) ($_GET['locale'] ?? 'en-US');
$route = (string) ($_GET['route'] ?? 'customers.list');
$recordId = isset($_GET['record_id']) && $_GET['record_id'] !== '' ? (string) $_GET['record_id'] : null;
$bannerHtml = isset($_GET['banner']) ? (string) $_GET['banner'] : null;

$ctx = $buildCtx($user, $tenant, $locale);
$boot = $dispatcher->bootstrap($ctx, $route, $recordId);

if (isset($_GET['search']) && $_GET['search'] !== '' && str_ends_with($route, '.list')) {
    $qRes = $dispatcher->dispatch($ctx, [
        'protocol_version' => '1.0.0',
        'request_id' => 'get-search',
        'panel_id' => 'admin',
        'instance_id' => $boot['instance_id'],
        'schema_definition_version' => '1.0.0',
        'base_revision' => $boot['revision'],
        'operation' => 'table.query',
        'target_id' => 'table',
        'payload' => ['search' => (string) $_GET['search'], 'sort' => 'id', 'direction' => 'asc', 'page' => 1, 'per_page' => 15],
    ]);
    $boot = $dispatcher->dispatch($ctx, [
        'protocol_version' => '1.0.0',
        'request_id' => 'get-search-resync',
        'panel_id' => 'admin',
        'instance_id' => $boot['instance_id'],
        'schema_definition_version' => '1.0.0',
        'base_revision' => $qRes['revision'],
        'operation' => 'resync',
        'target_id' => 'panel/resync',
        'payload' => [],
    ]);
}

header('Content-Type: text/html; charset=utf-8');
echo $renderer->renderDocument($boot, [
    'basePath' => $basePath,
    'assetBaseUrl' => $basePath . '/assets',
    'csrfToken' => $csrfSecret,
    'cspNonce' => $cspNonce,
    'user' => $user,
    'tenant' => $tenant,
    'locale' => $locale,
    'bannerHtml' => $bannerHtml,
]);
