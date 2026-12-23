<?php

declare(strict_types=1);

namespace PanelSuite\Symfony\Http;

use Doctrine\DBAL\Connection;
use PanelSuite\Core\Contracts\ClockPort;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\SystemClock;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\ProtocolException;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Contracts\Service\ResetInterface;

/**
 * Constructs immutable per-request RequestContext from Symfony Request without globals (ADR-0002).
 * Implements ResetInterface for Symfony long-lived worker runtimes (FrankenPHP/RoadRunner/OpenSwoole).
 */
final class SymfonyRequestContextFactory implements ResetInterface
{
    private ?RequestContext $lastBuilt = null;

    public function __construct(
        private readonly Connection $conn,
        private readonly ClockPort $clock = new SystemClock,
    ) {}

    /**
     * @param  array{user?: string, tenant?: string, locale?: string}  $overrides
     */
    public function fromHttpRequest(Request $request, string $panelId, array $overrides = []): RequestContext
    {
        $userId = $overrides['user'] ?? (string) ($request->headers->get('X-Panel-User') ?: $request->query->get('user', ''));
        $tenantSlugOrId = $overrides['tenant'] ?? (string) ($request->headers->get('X-Panel-Tenant') ?: $request->query->get('tenant', ''));
        $sessionId = (string) ($request->headers->get('X-Panel-Session') ?: ($request->hasSession() ? $request->getSession()->getId() : 'sf-sess'));

        $principal = null;
        $locale = 'en-US';
        $timezone = 'America/New_York';

        if ($userId !== '') {
            $u = $this->conn->fetchAssociative('SELECT * FROM users WHERE id = ? LIMIT 1', [$userId]);
            if ($u !== false) {
                $locale = (string) ($u['locale'] ?? 'en-US');

                $roles = [];
                if ($tenantSlugOrId !== '') {
                    $rows = $this->conn->fetchAllAssociative(
                        'SELECT m.role FROM memberships m INNER JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = ? AND (t.id = ? OR t.slug = ?)',
                        [$userId, $tenantSlugOrId, $tenantSlugOrId],
                    );
                    foreach ($rows as $r) {
                        $roles[] = (string) $r['role'];
                    }
                }

                $principal = new Principal(
                    id: (string) $u['id'],
                    guard: 'panel',
                    modelType: 'users',
                    roles: $roles,
                );
            }
        }

        $reqLocale = $overrides['locale'] ?? $request->headers->get('X-Panel-Locale') ?? $request->query->get('locale');
        if (is_string($reqLocale) && $reqLocale !== '') {
            $locale = $reqLocale;
        }
        $reqTz = $request->headers->get('X-Panel-Timezone') ?? $request->query->get('timezone');
        if (is_string($reqTz) && $reqTz !== '') {
            $timezone = $reqTz;
        }

        $tenant = null;
        $currency = 'USD';
        if ($tenantSlugOrId !== '') {
            $t = $this->conn->fetchAssociative('SELECT * FROM tenants WHERE id = ? OR slug = ? LIMIT 1', [$tenantSlugOrId, $tenantSlugOrId]);
            if ($t === false) {
                throw new ProtocolException(ErrorCode::NOT_FOUND, "Unknown tenant: {$tenantSlugOrId}");
            }
            $currency = (string) ($t['default_currency'] ?? 'USD');
            $tenant = new TenantContext(
                id: (string) $t['id'],
                slug: (string) $t['slug'],
                name: (string) $t['name'],
                defaultCurrency: $currency,
                defaultTimezone: (string) ($t['default_timezone'] ?? 'UTC'),
            );
        }

        $correlationId = (string) ($request->headers->get('X-Correlation-Id') ?: ('sf-' . bin2hex(random_bytes(8))));

        $ctx = new RequestContext(
            correlationId: $correlationId,
            panelId: $panelId,
            principal: $principal,
            sessionId: $sessionId !== '' ? $sessionId : null,
            tenant: $tenant,
            locale: $locale,
            timezone: $timezone,
            currency: $currency,
            deadlineUtcMs: $this->clock->nowMillis() + 30_000,
            trustedOrigin: $request->getSchemeAndHttpHost(),
            clock: $this->clock,
        );
        $this->lastBuilt = $ctx;

        return $ctx;
    }

    public function reset(): void
    {
        $this->lastBuilt = null;
    }

    public function lastBuiltContext(): ?RequestContext
    {
        return $this->lastBuilt;
    }
}
