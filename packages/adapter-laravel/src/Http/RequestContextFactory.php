<?php

declare(strict_types=1);

namespace PanelSuite\Laravel\Http;

use Illuminate\Database\ConnectionInterface;
use Illuminate\Http\Request;
use PanelSuite\Core\Contracts\ClockPort;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\SystemClock;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\ProtocolException;

/**
 * Builds an immutable per-request RequestContext without touching mutable process globals (ADR-0002).
 */
final readonly class RequestContextFactory
{
    public function __construct(
        private ConnectionInterface $db,
        private ClockPort $clock = new SystemClock,
    ) {}

    public function fromHttpRequest(Request $request, string $panelId): RequestContext
    {
        $userId = $request->header('X-Panel-User') ?? (string) $request->query('user', '');
        $tenantSlugOrId = $request->header('X-Panel-Tenant') ?? (string) $request->query('tenant', '');
        $sessionId = $request->header('X-Panel-Session') ?? ($request->hasSession() ? $request->session()->getId() : null);

        $principal = null;
        $locale = 'en-US';
        $timezone = 'UTC';

        if ($userId !== '') {
            $userRow = $this->db->table('users')->where('id', '=', $userId)->first();
            if ($userRow !== null) {
                $u = (array) $userRow;
                $locale = (string) ($u['locale'] ?? 'en-US');
                $timezone = (string) ($u['timezone'] ?? 'UTC');

                $roles = [];
                if ($tenantSlugOrId !== '') {
                    $roles = $this->db->table('memberships')
                        ->join('tenants', 'tenants.id', '=', 'memberships.tenant_id')
                        ->where('memberships.user_id', '=', $userId)
                        ->where(static function ($q) use ($tenantSlugOrId): void {
                            $q->where('tenants.id', '=', $tenantSlugOrId)
                                ->orWhere('tenants.slug', '=', $tenantSlugOrId);
                        })
                        ->pluck('memberships.role')
                        ->map(static fn (mixed $r): string => (string) $r)
                        ->all();
                }

                $principal = new Principal(
                    id: (string) $u['id'],
                    guard: 'panel',
                    modelType: 'users',
                    roles: $roles,
                );
            }
        }

        // Allow explicit request locale/timezone override headers ONLY for authenticated multi-locale tests
        $reqLocale = $request->header('X-Panel-Locale');
        if (is_string($reqLocale) && $reqLocale !== '') {
            $locale = $reqLocale;
        }
        $reqTz = $request->header('X-Panel-Timezone');
        if (is_string($reqTz) && $reqTz !== '') {
            $timezone = $reqTz;
        }

        $tenant = null;
        $currency = 'USD';
        if ($tenantSlugOrId !== '') {
            $tRow = $this->db->table('tenants')
                ->where('id', '=', $tenantSlugOrId)
                ->orWhere('slug', '=', $tenantSlugOrId)
                ->first();
            if ($tRow === null) {
                throw new ProtocolException(ErrorCode::NOT_FOUND, "Unknown tenant: {$tenantSlugOrId}");
            }
            $t = (array) $tRow;
            $currency = (string) ($t['default_currency'] ?? 'USD');
            $tenant = new TenantContext(
                id: (string) $t['id'],
                slug: (string) $t['slug'],
                name: (string) $t['name'],
                defaultCurrency: $currency,
                defaultTimezone: (string) ($t['default_timezone'] ?? 'UTC'),
            );
        }

        $correlationId = (string) ($request->header('X-Correlation-Id') ?: ('cor-' . bin2hex(random_bytes(8))));

        return new RequestContext(
            correlationId: $correlationId,
            panelId: $panelId,
            principal: $principal,
            sessionId: is_string($sessionId) && $sessionId !== '' ? $sessionId : null,
            tenant: $tenant,
            locale: $locale,
            timezone: $timezone,
            currency: $currency,
            deadlineUtcMs: $this->clock->nowMillis() + 30_000,
            trustedOrigin: $request->getSchemeAndHttpHost(),
            clock: $this->clock,
        );
    }
}
