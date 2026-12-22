<?php

declare(strict_types=1);

namespace PanelSuite\Laravel\Policy;

use Illuminate\Database\ConnectionInterface;
use PanelSuite\Core\Contracts\PolicyPort;
use PanelSuite\Core\Contracts\RequestContext;

/**
 * Deny-by-default RBAC/membership PolicyPort (PS-RBAC-001).
 */
final readonly class MembershipPolicy implements PolicyPort
{
    public function __construct(private ConnectionInterface $db) {}

    public function canAccessPanel(RequestContext $ctx, string $panelId): bool
    {
        return $ctx->principal !== null;
    }

    public function canAccessTenant(RequestContext $ctx, string $tenantId): bool
    {
        if ($ctx->principal === null) {
            return false;
        }

        return $this->db->table('memberships')
            ->where('tenant_id', '=', $tenantId)
            ->where('user_id', '=', $ctx->principal->id)
            ->exists();
    }

    public function authorize(RequestContext $ctx, string $resource, string $ability, ?array $record = null): bool
    {
        if ($ctx->principal === null || $ctx->tenantId() === null) {
            return false;
        }

        $membership = $this->db->table('memberships')
            ->where('tenant_id', '=', $ctx->tenantId())
            ->where('user_id', '=', $ctx->principal->id)
            ->first();

        if ($membership === null) {
            return false;
        }

        if ($record !== null && isset($record['tenant_id']) && (string) $record['tenant_id'] !== $ctx->tenantId()) {
            return false;
        }

        $role = (string) ((array) $membership)['role'];

        return match ($role) {
            'admin' => in_array($ability, ['viewAny', 'view', 'create', 'update', 'delete', 'restore', 'forceDelete', 'replicate', 'approve', 'export', 'import'], true),
            'manager' => in_array($ability, ['viewAny', 'view', 'create', 'update', 'replicate', 'approve', 'export'], true),
            'viewer' => in_array($ability, ['viewAny', 'view'], true),
            default => false,
        };
    }

    public function maskedFields(RequestContext $ctx, string $resource): array
    {
        if ($resource !== 'customers' || $ctx->principal === null || $ctx->tenantId() === null) {
            return $resource === 'customers' ? ['tax_id'] : [];
        }

        $membership = $this->db->table('memberships')
            ->where('tenant_id', '=', $ctx->tenantId())
            ->where('user_id', '=', $ctx->principal->id)
            ->first();

        $role = $membership !== null ? (string) ((array) $membership)['role'] : '';

        return $role === 'admin' ? [] : ['tax_id'];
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
}
