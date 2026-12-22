<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

/**
 * Deny-by-default authorization port (PS-RBAC-001).
 */
interface PolicyPort
{
    public function canAccessPanel(RequestContext $ctx, string $panelId): bool;

    public function canAccessTenant(RequestContext $ctx, string $tenantId): bool;

    /**
     * @param  array<string, mixed>|null  $record
     */
    public function authorize(RequestContext $ctx, string $resource, string $ability, ?array $record = null): bool;

    /**
     * @return list<string>
     */
    public function maskedFields(RequestContext $ctx, string $resource): array;

    /**
     * @param  array<string, mixed>  $input
     * @param  list<string>  $schemaWritableFields
     * @return array<string, mixed>
     */
    public function filterWritable(RequestContext $ctx, string $resource, array $input, array $schemaWritableFields): array;
}
