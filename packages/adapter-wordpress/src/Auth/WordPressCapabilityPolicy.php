<?php

declare(strict_types=1);

namespace PanelSuite\WordPress\Auth;

use PanelSuite\Core\Contracts\PolicyPort;
use PanelSuite\Core\Contracts\RequestContext;

/**
 * WordPress Capability RBAC Policy (GPL-2.0-or-later, PRD §5 & §7).
 * Enforces real WordPress capabilities (`user_can` / `current_user_can`) and multisite blog membership.
 * CRITICAL SECURITY RULE: `wp_verify_nonce()` is CSRF protection ONLY — a valid nonce NEVER authorizes access!
 */
final readonly class WordPressCapabilityPolicy implements PolicyPort
{
    /** @var array<string, string> */
    private const array ABILITY_TO_WP_CAP = [
        'viewAny' => 'panel_suite_view',
        'view' => 'panel_suite_view',
        'create' => 'panel_suite_create',
        'update' => 'panel_suite_edit',
        'delete' => 'panel_suite_delete',
        'restore' => 'panel_suite_delete',
        'forceDelete' => 'panel_suite_delete',
        'replicate' => 'panel_suite_create',
        'approve' => 'panel_suite_approve',
        'export' => 'panel_suite_export',
        'import' => 'panel_suite_import',
    ];

    /**
     * @param  array<string, int>  $tenantToBlogIdMap
     */
    public function __construct(
        private array $tenantToBlogIdMap = [
            't-acme' => 1,
            't-beta' => 2,
        ],
    ) {}

    public function canAccessPanel(RequestContext $ctx, string $panelId): bool
    {
        $wpUserId = $this->resolveWpUserId($ctx);
        if ($wpUserId === null) {
            return false;
        }
        $blogId = $this->resolveTargetBlogId($ctx->tenantId());
        if (! $this->isMemberOfCurrentOrTargetBlog($wpUserId, $blogId)) {
            return false;
        }

        return $this->userHasCapability($wpUserId, 'panel_suite_view', $blogId);
    }

    public function canAccessTenant(RequestContext $ctx, string $tenantId): bool
    {
        $wpUserId = $this->resolveWpUserId($ctx);
        if ($wpUserId === null) {
            return false;
        }
        $targetBlogId = $this->resolveTargetBlogId($tenantId);

        return $this->isMemberOfCurrentOrTargetBlog($wpUserId, $targetBlogId);
    }

    public function authorize(RequestContext $ctx, string $resource, string $ability, ?array $record = null): bool
    {
        $wpUserId = $this->resolveWpUserId($ctx);
        if ($wpUserId === null || $ctx->tenantId() === null) {
            return false;
        }
        if ($record !== null && isset($record['tenant_id']) && (string) $record['tenant_id'] !== $ctx->tenantId()) {
            return false;
        }

        $blogId = $this->resolveTargetBlogId($ctx->tenantId());
        if (! $this->isMemberOfCurrentOrTargetBlog($wpUserId, $blogId)) {
            return false;
        }

        $wpCap = self::ABILITY_TO_WP_CAP[$ability] ?? null;
        if ($wpCap === null) {
            return false;
        }

        return $this->userHasCapability($wpUserId, $wpCap, $blogId);
    }

    public function maskedFields(RequestContext $ctx, string $resource): array
    {
        if ($resource !== 'customers') {
            return [];
        }
        $wpUserId = $this->resolveWpUserId($ctx);
        if ($wpUserId === null) {
            return ['tax_id'];
        }
        $blogId = $this->resolveTargetBlogId($ctx->tenantId());
        if (! $this->isMemberOfCurrentOrTargetBlog($wpUserId, $blogId)) {
            return ['tax_id'];
        }

        return $this->userHasCapability($wpUserId, 'panel_suite_view_tax_id', $blogId) ? [] : ['tax_id'];
    }

    public function filterWritable(RequestContext $ctx, string $resource, array $input, array $schemaWritableFields): array
    {
        $filtered = [];
        foreach ($schemaWritableFields as $field) {
            if (array_key_exists($field, $input)) {
                $filtered[$field] = $input[$field];
            }
        }

        return $filtered;
    }

    /**
     * Verifies BOTH CSRF nonce AND WordPress capability authorization.
     * Explicitly enforces that a valid nonce alone NEVER grants authorization.
     */
    public function verifyNonceAndCapability(
        ?string $nonce,
        string $nonceAction,
        RequestContext $ctx,
        string $resource,
        string $ability,
    ): bool {
        if (! is_string($nonce) || $nonce === '') {
            return false;
        }
        if (function_exists('wp_verify_nonce') && ! wp_verify_nonce($nonce, $nonceAction)) {
            return false;
        }

        return $this->authorize($ctx, $resource, $ability);
    }

    private function resolveWpUserId(RequestContext $ctx): ?int
    {
        if ($ctx->principal === null) {
            return null;
        }
        if (ctype_digit($ctx->principal->id) && (int) $ctx->principal->id > 0) {
            return (int) $ctx->principal->id;
        }
        if (function_exists('get_user_by')) {
            $u = get_user_by('login', $ctx->principal->id);
            if ($u instanceof \WP_User && $u->ID > 0) {
                return (int) $u->ID;
            }
        }

        return null;
    }

    private function resolveTargetBlogId(?string $tenantId): int
    {
        if ($tenantId === null) {
            return function_exists('get_current_blog_id') ? (int) get_current_blog_id() : 1;
        }
        if (isset($this->tenantToBlogIdMap[$tenantId])) {
            return $this->tenantToBlogIdMap[$tenantId];
        }
        if (preg_match('/^blog-(\d+)$/', $tenantId, $m) === 1) {
            return (int) $m[1];
        }

        return function_exists('get_current_blog_id') ? (int) get_current_blog_id() : 1;
    }

    private function isMemberOfCurrentOrTargetBlog(int $wpUserId, int $blogId): bool
    {
        if (function_exists('is_multisite') && is_multisite() && function_exists('is_user_member_of_blog')) {
            if (! is_user_member_of_blog($wpUserId, $blogId)) {
                return false;
            }
        }

        return true;
    }

    private function userHasCapability(int $wpUserId, string $cap, int $blogId): bool
    {
        if (! function_exists('user_can')) {
            return false;
        }
        if (function_exists('is_multisite') && is_multisite() && function_exists('switch_to_blog') && function_exists('restore_current_blog')) {
            $current = function_exists('get_current_blog_id') ? (int) get_current_blog_id() : 1;
            if ($current !== $blogId) {
                switch_to_blog($blogId);
                try {
                    return user_can($wpUserId, $cap) || user_can($wpUserId, 'manage_options');
                } finally {
                    restore_current_blog();
                }
            }
        }

        return user_can($wpUserId, $cap) || user_can($wpUserId, 'manage_options');
    }
}
