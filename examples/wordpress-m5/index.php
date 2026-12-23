<?php

declare(strict_types=1);

/**
 * Real WordPress 7.2 + sqlite-database-integration HTTP Admin/Protocol mount for M5 Chromium E2E.
 * Serves native Panel Suite HTML & React builds inside an isolated WordPress Admin shell.
 */

$repoRoot = dirname(__DIR__, 2);
$wpSourceDir = $repoRoot . '/.reference/wordpress-test';
$dbFile = getenv('PANEL_SUITE_DB') ?: (sys_get_temp_dir() . '/ps-m5-wp-' . getmypid() . '.sqlite');
$workDir = getenv('PANEL_SUITE_WP_DIR') ?: (sys_get_temp_dir() . '/ps-wp-http-' . getmypid());
$basePath = rtrim(getenv('PANEL_SUITE_BASE_PATH') ?: '/admin-proxy', '/');
$mode = getenv('PANEL_SUITE_MODE') === 'react' ? 'react' : 'html';
$storageDir = getenv('PANEL_SUITE_STORAGE_DIR') ?: (sys_get_temp_dir() . '/ps-m5-wp-storage-' . getmypid());

if (! is_dir($workDir . '/wp-content/plugins')) {
    mkdir($workDir . '/wp-content/plugins', 0775, true);
    $implDir = $wpSourceDir . '/wp-content/plugins/sqlite-database-integration';
    $dbCopy = str_replace(
        ['{SQLITE_IMPLEMENTATION_FOLDER_PATH}', '{SQLITE_PLUGIN}'],
        [$implDir, 'sqlite-database-integration/load.php'],
        (string) file_get_contents($implDir . '/db.copy'),
    );
    file_put_contents($workDir . '/wp-content/db.php', $dbCopy);
    @symlink($implDir, $workDir . '/wp-content/plugins/sqlite-database-integration');
}

$_SERVER['HTTP_HOST'] ??= '127.0.0.1';
$_SERVER['SERVER_NAME'] ??= '127.0.0.1';
$_SERVER['REQUEST_METHOD'] ??= 'GET';
$_SERVER['REQUEST_URI'] ??= '/';

define('ABSPATH', $wpSourceDir . '/');
define('WP_CONTENT_DIR', $workDir . '/wp-content');
define('DB_ENGINE', 'sqlite');
define('DB_PATH', $dbFile);
define('DB_NAME', 'wordpress');
define('DB_USER', 'root');
define('DB_PASSWORD', '');
define('DB_HOST', 'localhost');
define('DB_CHARSET', 'utf8');
define('DB_COLLATE', '');
$table_prefix = 'wp_';
define('AUTH_KEY', 'ps-http-auth-key-1234567890');
define('SECURE_AUTH_KEY', 'ps-http-sec-key-1234567890');
define('LOGGED_IN_KEY', 'ps-http-log-key-1234567890');
define('NONCE_KEY', 'ps-http-nonce-key-1234567890');
define('AUTH_SALT', 'ps-http-auth-salt-1234567890');
define('SECURE_AUTH_SALT', 'ps-http-sec-salt-1234567890');
define('LOGGED_IN_SALT', 'ps-http-log-salt-1234567890');
define('NONCE_SALT', 'ps-http-nonce-salt-1234567890');
if (! is_file($dbFile) || filesize($dbFile) === 0) {
    define('WP_INSTALLING', true);
}

require_once $wpSourceDir . '/wp-settings.php';
require_once $repoRoot . '/vendor/autoload.php';
require_once $repoRoot . '/examples/laravel-react-m1/app/PanelSuite/ReferenceDomainPanelFactory.php';
require_once $repoRoot . '/packages/adapter-wordpress/panel-suite.php';

use App\PanelSuite\ReferenceDomainPanelFactory;
use PanelSuite\Core\Contracts\FixedClock;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\SystemClock;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Core\Protocol\ReadinessChecker;
use PanelSuite\Laravel\Storage\LocalStorageAdapter;
use PanelSuite\RenderHtml\HtmlPanelRenderer;
use PanelSuite\WordPress\Auth\WordPressCapabilityPolicy;
use PanelSuite\WordPress\Persistence\WpdbPersistenceAdapter;
use PanelSuite\WordPress\State\WpdbIdempotencyLedger;
use PanelSuite\WordPress\State\WpdbStateStore;

global $wpdb;
if (! $wpdb->get_var("SHOW TABLES LIKE '{$wpdb->users}'")) {
    require_once ABSPATH . 'wp-admin/includes/upgrade.php';
    require_once ABSPATH . 'wp-admin/includes/schema.php';
    wp_install('Panel Suite WP Admin', 'wpadmin', 'wpadmin@example.test', true, '', 'pw-strong-123!');
}

$persistence = new WpdbPersistenceAdapter($wpdb);
$persistence->migrateAndSeedBlogTables($repoRoot, 't-acme');
$stateStore = new WpdbStateStore($wpdb);
$idempotency = new WpdbIdempotencyLedger($wpdb);

$ensureWpUser = static function (string $login, array $caps): int {
    $u = get_user_by('login', $login);
    if (! $u instanceof WP_User) {
        $id = wp_create_user($login, 'pw-' . $login, $login . '@example.test');
        $u = new WP_User($id);
        $u->set_role('subscriber');
        foreach ($caps as $c) {
            $u->add_cap($c);
        }
    }

    return (int) $u->ID;
};

$wpIds = [
    'u-admin' => $ensureWpUser('u-admin', ['panel_suite_view', 'panel_suite_create', 'panel_suite_edit', 'panel_suite_delete', 'panel_suite_view_tax_id', 'panel_suite_approve', 'panel_suite_export', 'panel_suite_import']),
    'u-manager' => $ensureWpUser('u-manager', ['panel_suite_view', 'panel_suite_create', 'panel_suite_edit', 'panel_suite_approve', 'panel_suite_export']),
    'u-viewer' => $ensureWpUser('u-viewer', ['panel_suite_view']),
];

$panel = ReferenceDomainPanelFactory::panelDefinition();
$policy = new WordPressCapabilityPolicy(['t-acme' => 1, 't-beta' => 2]);
$clock = getenv('PANEL_SUITE_FIXED_CLOCK') === '1' ? new FixedClock('2026-12-22T12:00:00Z') : new SystemClock;
$dispatcher = new PanelDispatcher(
    panel: $panel,
    persistence: $persistence,
    stateStore: $stateStore,
    idempotency: $idempotency,
    policy: $policy,
    storage: new LocalStorageAdapter($storageDir . '/q', $storageDir . '/d'),
);
$renderer = new HtmlPanelRenderer;

$uriPath = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?: '/';
$relPath = ($basePath !== '' && str_starts_with($uriPath, $basePath)) ? (substr($uriPath, strlen($basePath)) ?: '/') : $uriPath;
$method = strtoupper($_SERVER['REQUEST_METHOD']);

$buildCtx = static function (?string $overrideUser = null, ?string $overrideTenant = null) use ($wpIds, $clock, $panel): RequestContext {
    $u = $overrideUser ?? ($_SERVER['HTTP_X_PANEL_USER'] ?? ($_GET['user'] ?? 'u-admin'));
    $t = $overrideTenant ?? ($_SERVER['HTTP_X_PANEL_TENANT'] ?? ($_GET['tenant'] ?? 'acme-north'));
    $locale = $_SERVER['HTTP_X_PANEL_LOCALE'] ?? ($_GET['locale'] ?? 'en-US');
    $wpId = $wpIds[$u] ?? 0;
    if ($wpId > 0) {
        wp_set_current_user($wpId);
    }
    $tenantObj = $t === 'beta-south' ? new TenantContext('t-beta', 'beta-south', 'Beta South') : new TenantContext('t-acme', 'acme-north', 'Acme Corp');

    return new RequestContext(
        correlationId: 'wp-http-' . bin2hex(random_bytes(4)),
        panelId: $panel->id,
        principal: $wpId > 0 ? new Principal((string) $wpId, 'wordpress', 'wp_users', [$u]) : null,
        sessionId: $_SERVER['HTTP_X_PANEL_SESSION'] ?? 'wp-http-sess',
        tenant: $tenantObj,
        locale: (string) $locale,
        timezone: 'UTC',
        currency: 'USD',
        deadlineUtcMs: $clock->nowMillis() + 30_000,
        trustedOrigin: 'http://127.0.0.1',
        clock: $clock,
    );
};

if ($method === 'GET' && $relPath === '/health/live') {
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['status' => 'ok', 'runtime' => 'wordpress-wpdb', 'wp_version' => $GLOBALS['wp_version'] ?? 'unknown', 'base_path' => $basePath]);
    exit;
}
if ($method === 'GET' && $relPath === '/health/ready') {
    $res = (new ReadinessChecker($persistence, $stateStore))->check();
    http_response_code((int) $res['http_status']);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($res);
    exit;
}
if ($method === 'GET' && $relPath === '/panels/admin/capabilities') {
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($dispatcher->capabilitiesManifest('wordpress-wpdb', PHP_VERSION));
    exit;
}
if ($method === 'GET' && $relPath === '/panels/admin/bootstrap') {
    $ctx = $buildCtx();
    try {
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode($dispatcher->bootstrap($ctx, (string) ($_GET['route'] ?? 'customers.list'), isset($_GET['record_id']) && $_GET['record_id'] !== '' ? (string) $_GET['record_id'] : null));
    } catch (ProtocolException $e) {
        http_response_code($e->errorCode->httpStatus());
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(['error' => ['code' => $e->errorCode->value, 'message' => $e->getMessage()]]);
    }
    exit;
}
if ($method === 'POST' && $relPath === '/panels/admin/intents') {
    $ctx = $buildCtx();
    $wantsFragment = ($_SERVER['HTTP_X_PANEL_HTML_FRAGMENT'] ?? '') === '1';
    $nonce = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? ($_SERVER['HTTP_X_WP_NONCE'] ?? '');
    if ($wantsFragment && ! wp_verify_nonce((string) $nonce, 'panel_suite_wp_rest')) {
        http_response_code(403);
        echo '<div class="ps-alert ps-alert-error">Invalid WP nonce</div>';
        exit;
    }
    $decoded = json_decode((string) file_get_contents('php://input'), true);
    try {
        $res = $dispatcher->dispatch($ctx, is_array($decoded) ? $decoded : []);
        if (! $wantsFragment) {
            header('Content-Type: application/json; charset=utf-8');
            echo json_encode($res);
            exit;
        }
        $resync = $dispatcher->dispatch($ctx, [
            'protocol_version' => '1.0.0', 'request_id' => 'wp-f-' . bin2hex(random_bytes(3)), 'panel_id' => 'admin',
            'instance_id' => $res['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => $res['revision'],
            'operation' => 'resync', 'target_id' => 'panel/resync', 'payload' => [],
        ]);
        $resync['validation_errors'] = $res['validation_errors'] ?? [];
        $resync['effects'] = $res['effects'] ?? [];
        header('Content-Type: text/html; charset=utf-8');
        echo $renderer->renderPanelFragment($resync, [
            'basePath' => $basePath,
            'csrfToken' => wp_create_nonce('panel_suite_wp_rest'),
            'user' => (string) ($_SERVER['HTTP_X_PANEL_USER'] ?? 'u-admin'),
            'tenant' => $ctx->tenant?->slug ?? 'acme-north',
            'locale' => $ctx->locale,
        ]);
    } catch (ProtocolException $e) {
        http_response_code($e->errorCode->httpStatus());
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(['error' => ['code' => $e->errorCode->value, 'message' => $e->getMessage()]]);
    }
    exit;
}

if ($method === 'GET' && $relPath === '/assets/panel-suite-html.min.js') {
    header('Content-Type: application/javascript; charset=utf-8');
    readfile($repoRoot . '/packages/ui-html/dist/panel-suite-html.min.js');
    exit;
}
if ($method === 'GET' && $relPath === '/assets/panel-suite-html.css') {
    header('Content-Type: text/css; charset=utf-8');
    readfile($repoRoot . '/packages/ui-html/dist/panel-suite-html.css');
    exit;
}
$spaDir = getenv('PANEL_SUITE_SPA_DIR') ?: ($repoRoot . '/examples/react-mixed-m2/public/dist');
if ($method === 'GET' && str_starts_with($relPath, '/assets/')) {
    $fname = substr($relPath, strlen('/assets/'));
    $file = $spaDir . '/assets/' . $fname;
    if (! str_contains($fname, '..') && ! str_contains($fname, '/') && is_file($file)) {
        header('Content-Type: ' . (str_ends_with($fname, '.js') ? 'application/javascript; charset=utf-8' : 'text/css; charset=utf-8'));
        readfile($file);
        exit;
    }
}

if ($method === 'GET' && $relPath === '/') {
    $nonce = base64_encode(random_bytes(16));
    header("Content-Security-Policy: default-src 'self'; script-src 'self' 'nonce-{$nonce}'; style-src 'self' 'nonce-{$nonce}'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
    header('Content-Type: text/html; charset=utf-8');
    if ($mode === 'react') {
        $html = (string) file_get_contents($spaDir . '/index.html');
        echo str_replace(
            ['__PS_CSP_NONCE__', '__PS_BASE_PATH__', './assets/', 'src="/assets/', 'href="/assets/', '<script type="module"'],
            [$nonce, $basePath, "{$basePath}/assets/", "src=\"{$basePath}/assets/", "href=\"{$basePath}/assets/", "<script type=\"module\" nonce=\"{$nonce}\""],
            $html,
        );
        exit;
    }
    $ctx = $buildCtx();
    $opts = [
        'basePath' => $basePath,
        'csrfToken' => wp_create_nonce('panel_suite_wp_rest'),
        'cspNonce' => $nonce,
        'user' => (string) ($_GET['user'] ?? 'u-admin'),
        'tenant' => (string) ($_GET['tenant'] ?? 'acme-north'),
        'locale' => (string) ($_GET['locale'] ?? 'en-US'),
    ];
    try {
        $boot = $dispatcher->bootstrap($ctx, (string) ($_GET['route'] ?? 'customers.list'), isset($_GET['record_id']) && $_GET['record_id'] !== '' ? (string) $_GET['record_id'] : null);
        echo $renderer->renderDocument($boot, $opts);
    } catch (ProtocolException $e) {
        http_response_code($e->errorCode->httpStatus());
        echo $renderer->renderDocument([
            'protocol_version' => '1.0.0',
            'request_id' => $ctx->correlationId,
            'instance_id' => 'wp-err',
            'revision' => 0,
            'schema_definition_version' => $panel->schemaDefinitionVersion,
            'sync_mode' => 'noop',
            'snapshot' => ['panel' => ['id' => 'admin', 'brand_name' => $panel->brandName, 'locale' => $ctx->locale], 'navigation' => [], 'resource' => null],
            'error' => ['code' => $e->errorCode->value, 'message' => $e->getMessage(), 'retryable' => $e->errorCode->isRetryable()],
        ], $opts);
    }
    exit;
}

http_response_code(404);
echo 'Not found';
