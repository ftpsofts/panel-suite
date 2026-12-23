<?php

declare(strict_types=1);

namespace PanelSuite\WordPress\Admin;

use PanelSuite\Core\Contracts\ClockPort;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\SystemClock;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\RenderHtml\HtmlPanelRenderer;
use PanelSuite\WordPress\Auth\WordPressCapabilityPolicy;
use WP_REST_Request;
use WP_REST_Response;

/**
 * WordPress Admin & REST integration mount (GPL-2.0-or-later).
 * - Uses prefixed handles (`panel_suite_`), isolated `.ps-wp-mount` DOM root, and multisite blog-safe cleanup.
 * - Shares one PanelDispatcher with WP Capability checks (`WordPressCapabilityPolicy`).
 */
final readonly class WordPressAdminMount
{
    public const string REST_NAMESPACE = 'panel-suite/v1';

    public const string NONCE_ACTION = 'panel_suite_wp_rest';

    public function __construct(
        private PanelDefinition $panel,
        private PanelDispatcher $dispatcher,
        private WordPressCapabilityPolicy $policy,
        private HtmlPanelRenderer $renderer = new HtmlPanelRenderer,
        private ClockPort $clock = new SystemClock,
    ) {}

    public function registerHooks(): void
    {
        if (! function_exists('add_action')) {
            return;
        }
        add_action('admin_menu', $this->registerAdminMenu(...), 20);
        add_action('rest_api_init', $this->registerRestRoutes(...), 10);
    }

    public function registerAdminMenu(): void
    {
        if (! function_exists('add_menu_page')) {
            return;
        }
        add_menu_page(
            $this->panel->brandName,
            'Panel Suite',
            'panel_suite_view',
            'panel-suite-admin',
            $this->renderAdminPage(...),
            'dashicons-admin-generic',
            58,
        );
    }

    public function registerRestRoutes(): void
    {
        if (! function_exists('register_rest_route')) {
            return;
        }
        register_rest_route(self::REST_NAMESPACE, '/panels/(?P<panel_id>[a-z0-9\-_]+)/bootstrap', [
            'methods' => 'GET',
            'callback' => $this->handleRestBootstrap(...),
            'permission_callback' => $this->checkRestPermission(...),
        ]);
        register_rest_route(self::REST_NAMESPACE, '/panels/(?P<panel_id>[a-z0-9\-_]+)/intents', [
            'methods' => 'POST',
            'callback' => $this->handleRestIntent(...),
            'permission_callback' => $this->checkRestMutationPermission(...),
        ]);
    }

    public function checkRestPermission(): bool
    {
        return function_exists('current_user_can') && (current_user_can('panel_suite_view') || current_user_can('manage_options'));
    }

    public function checkRestMutationPermission(WP_REST_Request $request): bool
    {
        if (! $this->checkRestPermission()) {
            return false;
        }
        $nonce = $request->get_header('X-WP-Nonce');
        if (! is_string($nonce) || $nonce === '') {
            return false;
        }
        if (function_exists('wp_verify_nonce') && ! wp_verify_nonce($nonce, self::NONCE_ACTION)) {
            return false;
        }

        return true;
    }

    public function renderAdminPage(string $basePath = '/wp-admin/admin.php?page=panel-suite-admin', string $route = 'customers.list'): string
    {
        $ctx = $this->buildCurrentWpContext();
        $boot = $this->dispatcher->bootstrap($ctx, $route);
        $nonce = function_exists('wp_create_nonce') ? wp_create_nonce(self::NONCE_ACTION) : 'wp-nonce';
        $fragment = $this->renderer->renderPanelFragment($boot, [
            'basePath' => $basePath,
            'csrfToken' => $nonce,
            'user' => $ctx->principal?->id ?? '',
            'tenant' => $ctx->tenant?->slug ?? '',
            'locale' => $ctx->locale,
        ]);

        return '<div class="wrap ps-wp-mount" data-ps-wp-blog="' . (function_exists('get_current_blog_id') ? (int) get_current_blog_id() : 1) . '">'
            . $fragment . '</div>';
    }

    public function handleRestBootstrap(WP_REST_Request $request): WP_REST_Response
    {
        $ctx = $this->buildCurrentWpContext();
        $route = (string) ($request->get_param('route') ?? 'customers.list');
        $recordId = $request->get_param('record_id');
        try {
            $res = $this->dispatcher->bootstrap($ctx, $route, is_string($recordId) && $recordId !== '' ? $recordId : null);

            return new WP_REST_Response($res, 200);
        } catch (ProtocolException $e) {
            return $this->errorRestResponse($e, $ctx->correlationId);
        }
    }

    public function handleRestIntent(WP_REST_Request $request): WP_REST_Response
    {
        $ctx = $this->buildCurrentWpContext();
        $nonce = $request->get_header('X-WP-Nonce');
        if (! $this->policy->verifyNonceAndCapability(is_string($nonce) ? $nonce : null, self::NONCE_ACTION, $ctx, 'customers', 'view')) {
            return $this->errorRestResponse(new ProtocolException(ErrorCode::FORBIDDEN, 'Missing WordPress capability or invalid WP nonce.'), $ctx->correlationId);
        }

        $payload = $request->get_json_params();
        if (! is_array($payload)) {
            return $this->errorRestResponse(new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'Malformed REST JSON payload.'), $ctx->correlationId);
        }
        try {
            $res = $this->dispatcher->dispatch($ctx, $payload);

            return new WP_REST_Response($res, 200);
        } catch (ProtocolException $e) {
            return $this->errorRestResponse($e, (string) ($payload['request_id'] ?? $ctx->correlationId));
        }
    }

    /**
     * Executes callback in target multisite blog context with guaranteed restore on exceptions.
     *
     * @template T
     *
     * @param  callable(): T  $fn
     * @return T
     */
    public static function withBlogContext(int $blogId, callable $fn): mixed
    {
        if (! function_exists('switch_to_blog') || ! function_exists('restore_current_blog')) {
            return $fn();
        }
        switch_to_blog($blogId);
        try {
            return $fn();
        } finally {
            restore_current_blog();
        }
    }

    public function buildCurrentWpContext(?int $overrideBlogId = null): RequestContext
    {
        $blogId = $overrideBlogId ?? (function_exists('get_current_blog_id') ? (int) get_current_blog_id() : 1);
        $user = function_exists('wp_get_current_user') ? wp_get_current_user() : null;
        $principal = null;
        if ($user instanceof \WP_User && $user->ID > 0) {
            $principal = new Principal(
                id: (string) $user->ID,
                guard: 'wordpress',
                modelType: 'wp_users',
                roles: array_values($user->roles),
            );
        }
        $tenantId = $blogId === 1 ? 't-acme' : ($blogId === 2 ? 't-beta' : "blog-{$blogId}");
        $slug = $blogId === 1 ? 'acme-north' : ($blogId === 2 ? 'beta-south' : "blog-{$blogId}");
        $name = function_exists('get_bloginfo') ? (string) get_bloginfo('name') : $slug;

        return new RequestContext(
            correlationId: 'wp-' . bin2hex(random_bytes(6)),
            panelId: $this->panel->id,
            principal: $principal,
            sessionId: function_exists('wp_get_session_token') ? (wp_get_session_token() ?: 'wp-sess-' . ($principal?->id ?? 'anon')) : 'wp-sess',
            tenant: new TenantContext($tenantId, $slug, $name),
            locale: function_exists('determine_locale') ? str_replace('_', '-', (string) determine_locale()) : 'en-US',
            timezone: function_exists('wp_timezone_string') ? ((string) wp_timezone_string() ?: 'UTC') : 'UTC',
            currency: 'USD',
            deadlineUtcMs: $this->clock->nowMillis() + 30_000,
            trustedOrigin: function_exists('home_url') ? (string) home_url() : 'http://127.0.0.1',
            clock: $this->clock,
        );
    }

    private function errorRestResponse(ProtocolException $e, string $requestId): WP_REST_Response
    {
        return new WP_REST_Response([
            'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
            'request_id' => $requestId,
            'instance_id' => 'wp-err',
            'revision' => 0,
            'schema_definition_version' => $this->panel->schemaDefinitionVersion,
            'sync_mode' => 'noop',
            'validation_errors' => $e->validationErrors,
            'server_mutations' => [],
            'effects' => [],
            'error' => [
                'code' => $e->errorCode->value,
                'message' => $e->getMessage(),
                'retryable' => $e->errorCode->isRetryable(),
            ],
        ], $e->errorCode->httpStatus());
    }
}
