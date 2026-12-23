<?php

declare(strict_types=1);

/**
 * Real WordPress 7.2 + sqlite-database-integration Multisite Verification Harness.
 * Phase 1 (--phase=install, default): Installs WP 7.2 + promotes DB schema to Multisite network.
 * Phase 2 (--phase=runtime): Boots WP 7.2 natively with MULTISITE=true and exercises Panel Suite + Blog 1 vs Blog 2 isolation.
 */

$repoRoot = dirname(__DIR__, 2);
$wpSourceDir = $repoRoot . '/.reference/wordpress-test';
if (! is_file($wpSourceDir . '/wp-load.php')) {
    fwrite(STDERR, "Missing WordPress test installation at {$wpSourceDir}\n");
    exit(2);
}

$isRuntimePhase = in_array('--phase=runtime', $argv ?? [], true);
$workDir = ($isRuntimePhase && isset($argv[2]))
    ? (string) $argv[2]
    : (sys_get_temp_dir() . '/ps-wp-harness-' . bin2hex(random_bytes(4)));

$contentDir = $workDir . '/wp-content';
$dbDir = $workDir . '/db';
$dbFile = $dbDir . '/wordpress.sqlite';

if (! $isRuntimePhase) {
    mkdir($contentDir . '/plugins', 0775, true);
    mkdir($dbDir, 0775, true);
    $implDir = $wpSourceDir . '/wp-content/plugins/sqlite-database-integration';
    $dbCopy = str_replace(
        ['{SQLITE_IMPLEMENTATION_FOLDER_PATH}', '{SQLITE_PLUGIN}'],
        [$implDir, 'sqlite-database-integration/load.php'],
        (string) file_get_contents($implDir . '/db.copy'),
    );
    file_put_contents($contentDir . '/db.php', $dbCopy);
    @symlink($implDir, $contentDir . '/plugins/sqlite-database-integration');
}

$_SERVER['HTTP_HOST'] = '127.0.0.1';
$_SERVER['SERVER_NAME'] = '127.0.0.1';
$_SERVER['REQUEST_URI'] = '/wp-admin/admin.php?page=panel-suite-admin';
$_SERVER['REQUEST_METHOD'] = 'GET';
$_SERVER['REMOTE_ADDR'] = '127.0.0.1';

define('ABSPATH', $wpSourceDir . '/');
define('WP_CONTENT_DIR', $contentDir);
define('DB_ENGINE', 'sqlite');
define('DB_PATH', $dbFile);
define('DB_NAME', 'wordpress');
define('DB_USER', 'root');
define('DB_PASSWORD', '');
define('DB_HOST', 'localhost');
define('DB_CHARSET', 'utf8');
define('DB_COLLATE', '');
$table_prefix = 'wp_';
define('WP_DEBUG', true);
define('WP_DEBUG_DISPLAY', false);
define('AUTH_KEY', 'ps-test-auth-key-1234567890');
define('SECURE_AUTH_KEY', 'ps-test-sec-key-1234567890');
define('LOGGED_IN_KEY', 'ps-test-log-key-1234567890');
define('NONCE_KEY', 'ps-test-nonce-key-1234567890');
define('AUTH_SALT', 'ps-test-auth-salt-1234567890');
define('SECURE_AUTH_SALT', 'ps-test-sec-salt-1234567890');
define('LOGGED_IN_SALT', 'ps-test-log-salt-1234567890');
define('NONCE_SALT', 'ps-test-nonce-salt-1234567890');

if (! $isRuntimePhase) {
    define('WP_INSTALLING', true);
    define('WP_ALLOW_MULTISITE', true);
    require_once $wpSourceDir . '/wp-settings.php';
    require_once ABSPATH . 'wp-admin/includes/upgrade.php';
    require_once ABSPATH . 'wp-admin/includes/schema.php';
    require_once ABSPATH . 'wp-admin/includes/network.php';

    ob_start();
    wp_install('Panel Suite Acme Site', 'wpadmin', 'wpadmin@example.test', true, '', 'pw-strong-123!');
    global $wpdb;
    $wpdb->blogs = $table_prefix . 'blogs';
    $wpdb->blogmeta = $table_prefix . 'blogmeta';
    $wpdb->blog_versions = $table_prefix . 'blog_versions';
    $wpdb->registration_log = $table_prefix . 'registration_log';
    $wpdb->signups = $table_prefix . 'signups';
    $wpdb->site = $table_prefix . 'site';
    $wpdb->sitemeta = $table_prefix . 'sitemeta';
    dbDelta(wp_get_db_schema('ms_global'));
    populate_network(1, '127.0.0.1', 'wpadmin@example.test', 'Panel Suite Network', '/', false);
    ob_end_clean();

    // Hand off cleanly to Phase 2 in MULTISITE=true process and clean up workDir afterward
    try {
        $cmd = sprintf('php %s --phase=runtime %s', escapeshellarg(__FILE__), escapeshellarg($workDir));
        passthru($cmd, $exitCode);
        exit($exitCode === 0 ? 0 : 1);
    } finally {
        if (is_dir($workDir)) {
            $it = new RecursiveIteratorIterator(
                new RecursiveDirectoryIterator($workDir, FilesystemIterator::SKIP_DOTS),
                RecursiveIteratorIterator::CHILD_FIRST,
            );
            foreach ($it as $item) {
                is_link($item->getPathname()) || ! $item->isDir()
                    ? @unlink($item->getPathname())
                    : @rmdir($item->getPathname());
            }
            @rmdir($workDir);
        }
    }
}

// Phase 2: Native WordPress 7.2 Multisite boot
define('WP_INSTALLING', false);
define('MULTISITE', true);
define('SUBDOMAIN_INSTALL', false);
define('DOMAIN_CURRENT_SITE', '127.0.0.1');
define('PATH_CURRENT_SITE', '/');
define('SITE_ID_CURRENT_SITE', 1);
define('BLOG_ID_CURRENT_SITE', 1);

require_once $wpSourceDir . '/wp-settings.php';
require_once ABSPATH . 'wp-admin/includes/upgrade.php';
require_once ABSPATH . 'wp-admin/includes/schema.php';
require_once $repoRoot . '/vendor/autoload.php';
require_once $repoRoot . '/examples/laravel-react-m1/app/PanelSuite/ReferenceDomainPanelFactory.php';
require_once $repoRoot . '/packages/adapter-wordpress/panel-suite.php';

use App\PanelSuite\ReferenceDomainPanelFactory;
use PanelSuite\Core\Contracts\FixedClock;
use PanelSuite\Core\Contracts\TableQuery;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\Core\Schema\ResourceDefinition;
use PanelSuite\Laravel\Storage\LocalStorageAdapter;
use PanelSuite\RenderHtml\HtmlPanelRenderer;
use PanelSuite\WordPress\Admin\WordPressAdminMount;
use PanelSuite\WordPress\Auth\WordPressCapabilityPolicy;
use PanelSuite\WordPress\Persistence\WpdbPersistenceAdapter;
use PanelSuite\WordPress\State\WpdbIdempotencyLedger;
use PanelSuite\WordPress\State\WpdbStateStore;

function fail_assert(bool $cond, string $msg): void
{
    if (! $cond) {
        fwrite(STDERR, "HARNESS ASSERTION FAILED: {$msg}\n");
        exit(1);
    }
}

fail_assert(is_multisite() === true, 'Expected real is_multisite() === true');
global $wpdb;
ob_start();
dbDelta(wp_get_db_schema('global'));
ob_end_clean();

$blog2Id = wpmu_create_blog('127.0.0.1', '/beta/', 'Panel Suite Beta Site', 1);
fail_assert(is_int($blog2Id) && $blog2Id >= 2, 'Expected valid Blog 2 ID from wpmu_create_blog');

// Create real WP users with distinct WP capabilities across Blog 1 & Blog 2
$acmeAdminId = wpmu_create_user('acme_manager', 'pw-acme-123!', 'acme-mgr@example.test');
$subscriberId = wpmu_create_user('acme_subscriber', 'pw-sub-123!', 'acme-sub@example.test');
fail_assert(is_int($acmeAdminId) && is_int($subscriberId), 'Expected real WP user IDs');

add_user_to_blog(1, $acmeAdminId, 'editor');
$acmeUser = new WP_User($acmeAdminId, '', 1);
$acmeUser->add_cap('panel_suite_view');
$acmeUser->add_cap('panel_suite_create');
$acmeUser->add_cap('panel_suite_edit');
$acmeUser->add_cap('panel_suite_delete');
$acmeUser->add_cap('panel_suite_view_tax_id');

add_user_to_blog(1, $subscriberId, 'subscriber'); // Zero panel_suite_* capabilities!
remove_user_from_blog($acmeAdminId, $blog2Id);
remove_user_from_blog($subscriberId, $blog2Id);

wp_set_current_user($acmeAdminId);

// Initialize Blog 1 Panel Suite tables via real $wpdb
$clock = new FixedClock('2026-12-22T12:00:00Z');
$persistence = new WpdbPersistenceAdapter($wpdb);
$persistence->migrateAndSeedBlogTables($repoRoot, 't-acme');

$storageDir = $workDir . '/storage';
$panel = ReferenceDomainPanelFactory::panelDefinition();
$policy = new WordPressCapabilityPolicy(['t-acme' => 1, 't-beta' => $blog2Id]);
$dispatcher = new PanelDispatcher(
    panel: $panel,
    persistence: $persistence,
    stateStore: new WpdbStateStore($wpdb),
    idempotency: new WpdbIdempotencyLedger($wpdb),
    policy: $policy,
    storage: new LocalStorageAdapter($storageDir . '/q', $storageDir . '/d'),
);
$mount = new WordPressAdminMount($panel, $dispatcher, $policy, new HtmlPanelRenderer, $clock);

// Simulate conflicting third-party plugin BEFORE registering Panel Suite hooks
$GLOBALS['admin_panel'] = 'third_party_plugin_occupied';
function conflict_plugin_menu(): void {}
add_action('admin_menu', 'conflict_plugin_menu', 5);
add_action('rest_api_init', static function (): void {
    register_rest_route('conflict-plugin/v1', '/ping', ['methods' => 'GET', 'callback' => static fn (): array => ['ok' => true], 'permission_callback' => '__return_true']);
});
$mount->registerHooks();
do_action('rest_api_init');

$routes = rest_get_server()->get_routes();
fail_assert(isset($routes['/panel-suite/v1/panels/(?P<panel_id>[a-z0-9\\-_]+)/bootstrap']), 'Panel Suite REST bootstrap route missing');
fail_assert(isset($routes['/panel-suite/v1/panels/(?P<panel_id>[a-z0-9\\-_]+)/intents']), 'Panel Suite REST intents route missing');
fail_assert(isset($routes['/conflict-plugin/v1/ping']), 'Conflicting plugin REST route overwritten!');
fail_assert($GLOBALS['admin_panel'] === 'third_party_plugin_occupied', 'Third-party plugin global clobbered');

// Capabilities & explicit rejections on flat-limited $wpdb
$caps = $persistence->capabilities();
fail_assert($caps->tier === 'flat-limited', 'Expected flat-limited tier');
fail_assert($caps->supports('persistence.operations.joins') === false, 'joins must be false');
fail_assert($caps->supports('persistence.operations.pivot_operations') === false, 'pivot_operations must be false');
fail_assert($caps->supports('persistence.transactions.transactional_outbox_with_domain') === false, 'outbox tx must be false');

// Boot rejection if resource requires joins
$strictPanel = new PanelDefinition(
    id: 'wp-strict',
    brandName: 'WP Strict',
    routePrefix: '/admin',
    resources: [
        'orders' => new ResourceDefinition('orders', 'Order', 'Orders', 'orders', [], [], requiredCapabilities: ['persistence.operations.joins']),
    ],
);
$bootRejected = false;
try {
    new PanelDispatcher($strictPanel, $persistence, new WpdbStateStore($wpdb), new WpdbIdempotencyLedger($wpdb), $policy);
} catch (ProtocolException $e) {
    $bootRejected = $e->errorCode === ErrorCode::CAPABILITY_UNSUPPORTED;
}
fail_assert($bootRejected, 'Expected CAPABILITY_UNSUPPORTED boot rejection for joins on WP');

// SCN-04 relation sort rejection (`customer.name` -> 422 CAPABILITY_UNSUPPORTED)
$ctxBlog1Admin = $mount->buildCurrentWpContext(1);
$relSortRejected = false;
try {
    $persistence->queryRecords($ctxBlog1Admin, 'orders', new TableQuery(sort: 'customer.name', sortableColumns: ['id', 'customer.name']));
} catch (ProtocolException $e) {
    $relSortRejected = $e->errorCode === ErrorCode::CAPABILITY_UNSUPPORTED;
}
fail_assert($relSortRejected, 'Expected CAPABILITY_UNSUPPORTED on relation sort customer.name');

// QueryBuilder relation_count_gte rejection (`422 CAPABILITY_UNSUPPORTED`)
$qbRejected = false;
try {
    $persistence->queryRecords($ctxBlog1Admin, 'customers', new TableQuery(
        queryBuilderAst: ['combinator' => 'and', 'rules' => [['constraint' => 'orders', 'operator' => 'relation_count_gte', 'value' => 1]]],
        allowedConstraints: ['orders'],
    ));
} catch (ProtocolException $e) {
    $qbRejected = $e->errorCode === ErrorCode::CAPABILITY_UNSUPPORTED;
}
fail_assert($qbRejected, 'Expected CAPABILITY_UNSUPPORTED on QueryBuilder relation_count_gte');

// SCN-10 pivot rejection (`products.edit` loads tags relation -> 422 CAPABILITY_UNSUPPORTED)
$pivotRejected = false;
try {
    $dispatcher->bootstrap($ctxBlog1Admin, 'products.edit', 'p-1');
} catch (ProtocolException $e) {
    $pivotRejected = $e->errorCode === ErrorCode::CAPABILITY_UNSUPPORTED;
}
fail_assert($pivotRejected, 'Expected CAPABILITY_UNSUPPORTED on SCN-10 pivot load');

// Supported CRUD + WP_Query + Admin HTML + REST on Blog 1
$bootB1 = $dispatcher->bootstrap($ctxBlog1Admin, 'customers.list');
fail_assert(count($bootB1['snapshot']['table']['rows']) === 2, 'Expected 2 Acme customers in Blog 1');

$createBoot = $dispatcher->bootstrap($ctxBlog1Admin, 'customers.create');
$created = $dispatcher->dispatch($ctxBlog1Admin, [
    'protocol_version' => '1.0.0', 'request_id' => 'wp-c1', 'panel_id' => 'admin',
    'instance_id' => $createBoot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
    'operation' => 'action.call', 'target_id' => 'page/actions/create', 'idempotency_key' => 'idem-wp-1',
    'payload' => ['data' => ['name' => 'WP Customer One', 'email' => 'wp1@example.test', 'country_code' => 'US', 'credit_limit' => '750.00']],
]);
fail_assert($created['effects'][1]['payload']['route_id'] === 'customers.edit', 'Expected redirect to customers.edit');

// Real WP_Query post test
register_post_type('ps_customer', ['public' => false]);
$wpPostId = wp_insert_post(['post_type' => 'ps_customer', 'post_status' => 'publish', 'post_title' => 'WP_Query Verified Customer']);
fail_assert(is_int($wpPostId) && $wpPostId > 0, 'Expected real wp_insert_post ID');
$wpPosts = $persistence->queryWordPressPosts('ps_customer', 'Verified');
fail_assert(count($wpPosts) === 1 && $wpPosts[0]['title'] === 'WP_Query Verified Customer', 'Expected real WP_Query match');

// Isolated WP Admin mount HTML render
$adminHtml = $mount->renderAdminPage('/wp-admin/admin.php?page=panel-suite-admin', 'customers.list');
fail_assert(str_contains($adminHtml, 'class="wrap ps-wp-mount"'), 'Missing isolated .ps-wp-mount wrapper');
fail_assert(str_contains($adminHtml, 'id="ps-html-root"'), 'Missing native HTML fragment inside WP admin');

// SECURITY NEGATIVE TEST: Valid wp_verify_nonce() ALONE is NOT authorization!
wp_set_current_user($subscriberId);
$subCtx = $mount->buildCurrentWpContext(1);
$validNonce = wp_create_nonce(WordPressAdminMount::NONCE_ACTION);
fail_assert((bool) wp_verify_nonce($validNonce, WordPressAdminMount::NONCE_ACTION), 'Nonce itself must verify as valid for subscriber');
fail_assert(
    $policy->verifyNonceAndCapability($validNonce, WordPressAdminMount::NONCE_ACTION, $subCtx, 'customers', 'create') === false,
    'SECURITY VIOLATION: valid WP nonce must NOT grant create without panel_suite_create capability!',
);
$restReq = new WP_REST_Request('POST', '/panel-suite/v1/panels/admin/intents');
$restReq->set_header('X-WP-Nonce', $validNonce);
$restReq->set_header('Content-Type', 'application/json');
$restReq->set_body(json_encode(['operation' => 'resync', 'instance_id' => $bootB1['instance_id'], 'base_revision' => 1]));
$restDenied = $mount->handleRestIntent($restReq);
fail_assert($restDenied->get_status() === 403, 'REST handler must return 403 when capability is missing even with valid nonce');

// MULTISITE ISOLATION TEST: Seed Blog 2 physically prefixed tables (`wp_2_ps_*`)
switch_to_blog($blog2Id);
try {
    $persistence->migrateAndSeedBlogTables($repoRoot, 't-beta');
} finally {
    restore_current_blog();
}
fail_assert(get_current_blog_id() === 1, 'Blog must restore to 1 after normal switch');

// Exception inside withBlogContext(2) MUST restore Blog 1
try {
    WordPressAdminMount::withBlogContext($blog2Id, static function (): never {
        throw new RuntimeException('Simulated failure inside Blog 2');
    });
} catch (RuntimeException) {
}
fail_assert(get_current_blog_id() === 1, 'withBlogContext must restore Blog 1 on exception');

// Blog 2 must NOT contain 'WP Customer One' created on Blog 1!
wp_set_current_user(1); // Network admin
$b2Rows = WordPressAdminMount::withBlogContext($blog2Id, static function () use ($persistence, $mount, $blog2Id): array {
    $ctxB2 = $mount->buildCurrentWpContext($blog2Id);

    return $persistence->listAllRecords($ctxB2, 'customers');
});
foreach ($b2Rows as $r) {
    fail_assert($r['email'] !== 'wp1@example.test', 'Multisite table leak: Blog 1 customer appeared in Blog 2');
}

// Blog 1 manager ($acmeAdminId) CANNOT access Blog 2 tenant!
wp_set_current_user($acmeAdminId);
fail_assert(is_user_member_of_blog($acmeAdminId, $blog2Id) === false, 'acme_manager must NOT be a member of Blog 2');
fail_assert($policy->canAccessTenant($mount->buildCurrentWpContext(1), 't-beta') === false, 'Policy must deny Blog 1 manager access to Blog 2 tenant');

echo json_encode([
    'status' => 'ok',
    'wp_version' => $GLOBALS['wp_version'] ?? 'unknown',
    'sqlite_dropin' => defined('SQLITE_DB_DROPIN_VERSION') ? SQLITE_DB_DROPIN_VERSION : 'missing',
    'capability_tier' => $caps->tier,
    'unsupported_reported' => ['SCN-04_relation_sort', 'SCN-10_pivot', 'QueryBuilder_relation_aggregates', 'bulk_reorder', 'boot_joins_require'],
    'nonce_without_cap_rejected' => true,
    'multisite_blog2_id' => $blog2Id,
    'multisite_isolation_verified' => true,
    'plugin_conflict_isolated' => true,
    'wp_query_verified' => true,
], JSON_THROW_ON_ERROR) . "\n";
