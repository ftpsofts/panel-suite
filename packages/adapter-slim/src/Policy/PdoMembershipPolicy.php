<?php

declare(strict_types=1);

namespace PanelSuite\Slim\Policy;

use PanelSuite\Core\Contracts\PolicyPort;
use PanelSuite\Core\Contracts\RequestContext;
use PDO;

/**
 * Pure PDO tenant membership + RBAC policy (PS-RBAC-001).
 * Evaluates explicit role allowances cleanly without ORM globals.
 */
final readonly class PdoMembershipPolicy implements PolicyPort
{
    public function __construct(private PDO $pdo) {}

    public function canAccessPanel(RequestContext $ctx, string $panelId): bool
    {
        return $ctx->principal !== null;
    }

    public function canAccessTenant(RequestContext $ctx, string $tenantId): bool
    {
        if ($ctx->principal === null) {
            return false;
        }
        $stmt = $this->pdo->prepare('SELECT 1 FROM memberships WHERE tenant_id = ? AND user_id = ? LIMIT 1');
        $stmt->execute([$tenantId, $ctx->principal->id]);

        return $stmt->fetchColumn() !== false;
    }

    public function authorize(RequestContext $ctx, string $resource, string $ability, ?array $record = null): bool
    {
        if ($ctx->principal === null || $ctx->tenantId() === null) {
            return false;
        }
        if ($record !== null && isset($record['tenant_id']) && (string) $record['tenant_id'] !== $ctx->tenantId()) {
            return false;
        }

        $stmt = $this->pdo->prepare('SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ? LIMIT 1');
        $stmt->execute([$ctx->tenantId(), $ctx->principal->id]);
        $role = $stmt->fetchColumn();
        if (! is_string($role) || $role === '') {
            return false;
        }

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

        $stmt = $this->pdo->prepare('SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ? LIMIT 1');
        $stmt->execute([$ctx->tenantId(), $ctx->principal->id]);
        $role = $stmt->fetchColumn();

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
