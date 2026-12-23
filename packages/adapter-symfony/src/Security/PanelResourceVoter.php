<?php

declare(strict_types=1);

namespace PanelSuite\Symfony\Security;

use PanelSuite\Core\Contracts\RequestContext;
use Symfony\Component\Security\Core\Authentication\Token\TokenInterface;
use Symfony\Component\Security\Core\Authorization\Voter\VoterInterface;

/**
 * Symfony Security Voter evaluating Panel Suite deny-by-default tenant + RBAC rules.
 */
final class PanelResourceVoter implements VoterInterface
{
    public const string ATTR_PREFIX = 'PANEL_SUITE_';

    /** @var list<string> */
    private const array SUPPORTED_ABILITIES = [
        'viewAny', 'view', 'create', 'update', 'delete',
        'restore', 'forceDelete', 'replicate', 'approve', 'export', 'import',
    ];

    /**
     * @param  array<int|string, mixed>  $attributes
     */
    public function vote(TokenInterface $token, mixed $subject, array $attributes, ?\Symfony\Component\Security\Core\Authorization\Voter\Vote $vote = null): int
    {
        $hasSupported = false;
        foreach ($attributes as $attr) {
            if (! is_string($attr) || ! str_starts_with($attr, self::ATTR_PREFIX)) {
                continue;
            }
            $ability = substr($attr, strlen(self::ATTR_PREFIX));
            if (! in_array($ability, self::SUPPORTED_ABILITIES, true)) {
                continue;
            }
            $hasSupported = true;
            if (! is_array($subject) || ! (($subject['ctx'] ?? null) instanceof RequestContext)) {
                return self::ACCESS_DENIED;
            }
            /** @var RequestContext $ctx */
            $ctx = $subject['ctx'];
            /** @var array<string, mixed>|null $record */
            $record = is_array($subject['record'] ?? null) ? $subject['record'] : null;
            $role = (string) ($subject['role'] ?? '');
            if (! $this->allowsRole($ctx, $role, $ability, $record)) {
                return self::ACCESS_DENIED;
            }
        }

        return $hasSupported ? self::ACCESS_GRANTED : self::ACCESS_ABSTAIN;
    }

    /**
     * @param  array<string, mixed>|null  $record
     */
    private function allowsRole(RequestContext $ctx, string $role, string $ability, ?array $record): bool
    {
        if ($ctx->principal === null || $ctx->tenantId() === null || $role === '') {
            return false;
        }
        if ($record !== null && isset($record['tenant_id']) && (string) $record['tenant_id'] !== $ctx->tenantId()) {
            return false;
        }

        return match ($role) {
            'admin' => in_array($ability, ['viewAny', 'view', 'create', 'update', 'delete', 'restore', 'forceDelete', 'replicate', 'approve', 'export', 'import'], true),
            'manager' => in_array($ability, ['viewAny', 'view', 'create', 'update', 'replicate', 'approve', 'export'], true),
            'viewer' => in_array($ability, ['viewAny', 'view'], true),
            default => false,
        };
    }
}
