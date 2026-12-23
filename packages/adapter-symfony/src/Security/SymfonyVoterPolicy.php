<?php

declare(strict_types=1);

namespace PanelSuite\Symfony\Security;

use Doctrine\DBAL\Connection;
use PanelSuite\Core\Contracts\PolicyPort;
use PanelSuite\Core\Contracts\RequestContext;
use Symfony\Component\Security\Core\Authentication\Token\UsernamePasswordToken;
use Symfony\Component\Security\Core\Authorization\Voter\VoterInterface;
use Symfony\Component\Security\Core\User\InMemoryUser;

/**
 * Bridges Panel Suite PolicyPort to Symfony's Security Voter architecture (PS-RBAC-001).
 */
final readonly class SymfonyVoterPolicy implements PolicyPort
{
    public function __construct(
        private Connection $conn,
        private PanelResourceVoter $voter = new PanelResourceVoter,
    ) {}

    public function canAccessPanel(RequestContext $ctx, string $panelId): bool
    {
        return $ctx->principal !== null;
    }

    public function canAccessTenant(RequestContext $ctx, string $tenantId): bool
    {
        if ($ctx->principal === null) {
            return false;
        }

        return $this->conn->fetchOne(
            'SELECT 1 FROM memberships WHERE tenant_id = ? AND user_id = ? LIMIT 1',
            [$tenantId, $ctx->principal->id],
        ) !== false;
    }

    public function authorize(RequestContext $ctx, string $resource, string $ability, ?array $record = null): bool
    {
        if ($ctx->principal === null || $ctx->tenantId() === null) {
            return false;
        }

        $role = $this->conn->fetchOne(
            'SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ? LIMIT 1',
            [$ctx->tenantId(), $ctx->principal->id],
        );
        if (! is_string($role) || $role === '') {
            return false;
        }

        $user = new InMemoryUser($ctx->principal->id, '', ['ROLE_' . strtoupper($role)]);
        $token = new UsernamePasswordToken($user, 'panel', $user->getRoles());

        $vote = $this->voter->vote(
            $token,
            ['ctx' => $ctx, 'resource' => $resource, 'record' => $record, 'role' => $role],
            [PanelResourceVoter::ATTR_PREFIX . $ability],
        );

        return $vote === VoterInterface::ACCESS_GRANTED;
    }

    public function maskedFields(RequestContext $ctx, string $resource): array
    {
        if ($resource !== 'customers' || $ctx->principal === null || $ctx->tenantId() === null) {
            return $resource === 'customers' ? ['tax_id'] : [];
        }

        $role = $this->conn->fetchOne(
            'SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ? LIMIT 1',
            [$ctx->tenantId(), $ctx->principal->id],
        );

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
