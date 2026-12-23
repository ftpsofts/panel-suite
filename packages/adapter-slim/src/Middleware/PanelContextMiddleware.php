<?php

declare(strict_types=1);

namespace PanelSuite\Slim\Middleware;

use PanelSuite\Core\Contracts\ClockPort;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\SystemClock;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PDO;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\MiddlewareInterface;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Psr7\Response;

/**
 * PSR-15 middleware constructing an immutable per-request RequestContext
 * bound strictly to PSR-7 ServerRequestInterface attributes (ADR-0002).
 * Zero mutable process globals, zero static caches across requests.
 */
final readonly class PanelContextMiddleware implements MiddlewareInterface
{
    public const string CONTEXT_ATTR = 'panel_suite.context';

    public function __construct(
        private PDO $pdo,
        private string $panelId,
        private string $schemaVersion = '1.0.0',
        private string $basePath = '/admin-proxy',
        private ClockPort $clock = new SystemClock,
    ) {}

    public function process(ServerRequestInterface $request, RequestHandlerInterface $handler): ResponseInterface
    {
        try {
            $ctx = $this->buildContext($request);
        } catch (ProtocolException $e) {
            $corr = $request->getHeaderLine('X-Correlation-Id') ?: 'slim-err';
            $payload = json_encode([
                'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
                'request_id' => $corr,
                'instance_id' => 'unknown',
                'revision' => 0,
                'schema_definition_version' => $this->schemaVersion,
                'sync_mode' => 'noop',
                'validation_errors' => $e->validationErrors,
                'server_mutations' => [],
                'effects' => [],
                'error' => [
                    'code' => $e->errorCode->value,
                    'message' => $e->getMessage(),
                    'retryable' => $e->errorCode->isRetryable(),
                ],
            ], JSON_THROW_ON_ERROR);

            $resp = new Response($e->errorCode->httpStatus());
            $resp->getBody()->write($payload);

            return $resp->withHeader('Content-Type', 'application/json; charset=utf-8');
        }

        return $handler->handle($request->withAttribute(self::CONTEXT_ATTR, $ctx));
    }

    /**
     * @param  array{user?: string, tenant?: string, locale?: string}  $overrides
     */
    public function buildContext(ServerRequestInterface $request, array $overrides = []): RequestContext
    {
        $query = $request->getQueryParams();
        $uriPath = $request->getUri()->getPath();
        $base = rtrim($this->basePath, '/');
        $relPath = ($base !== '' && str_starts_with($uriPath, $base)) ? (substr($uriPath, strlen($base)) ?: '/') : $uriPath;
        $isHtmlDocRoute = strtoupper($request->getMethod()) === 'GET' && $relPath === '/';

        $defaultUser = $isHtmlDocRoute ? 'u-admin' : '';
        $defaultTenant = $isHtmlDocRoute ? 'acme-north' : '';

        $userId = $overrides['user']
            ?? ($request->getHeaderLine('X-Panel-User') ?: (is_string($query['user'] ?? null) ? $query['user'] : $defaultUser));
        $tenantSlugOrId = $overrides['tenant']
            ?? ($request->getHeaderLine('X-Panel-Tenant') ?: (is_string($query['tenant'] ?? null) ? $query['tenant'] : $defaultTenant));
        $sessionId = $request->getHeaderLine('X-Panel-Session') ?: 'slim-sess';

        $principal = null;
        $locale = 'en-US';
        $timezone = 'America/New_York';

        if ($userId !== '') {
            $stmt = $this->pdo->prepare('SELECT * FROM users WHERE id = ? LIMIT 1');
            $stmt->execute([$userId]);
            $u = $stmt->fetch(PDO::FETCH_ASSOC);
            if (is_array($u)) {
                $locale = (string) ($u['locale'] ?? 'en-US');

                $roles = [];
                if ($tenantSlugOrId !== '') {
                    $rStmt = $this->pdo->prepare(
                        'SELECT m.role FROM memberships m INNER JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = ? AND (t.id = ? OR t.slug = ?)',
                    );
                    $rStmt->execute([$userId, $tenantSlugOrId, $tenantSlugOrId]);
                    foreach ($rStmt->fetchAll(PDO::FETCH_COLUMN) as $r) {
                        $roles[] = (string) $r;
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

        $reqLocale = $overrides['locale']
            ?? ($request->getHeaderLine('X-Panel-Locale') ?: ($query['locale'] ?? null));
        if (is_string($reqLocale) && $reqLocale !== '') {
            $locale = $reqLocale;
        }
        $reqTz = $request->getHeaderLine('X-Panel-Timezone') ?: ($query['timezone'] ?? null);
        if (is_string($reqTz) && $reqTz !== '') {
            $timezone = $reqTz;
        }

        $tenant = null;
        $currency = 'USD';
        if ($tenantSlugOrId !== '') {
            $tStmt = $this->pdo->prepare('SELECT * FROM tenants WHERE id = ? OR slug = ? LIMIT 1');
            $tStmt->execute([$tenantSlugOrId, $tenantSlugOrId]);
            $t = $tStmt->fetch(PDO::FETCH_ASSOC);
            if (! is_array($t)) {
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

        $correlationId = $request->getHeaderLine('X-Correlation-Id') ?: ('slim-' . bin2hex(random_bytes(8)));

        return new RequestContext(
            correlationId: $correlationId,
            panelId: $this->panelId,
            principal: $principal,
            sessionId: $sessionId,
            tenant: $tenant,
            locale: $locale,
            timezone: $timezone,
            currency: $currency,
            deadlineUtcMs: $this->clock->nowMillis() + 30_000,
            trustedOrigin: $request->getHeaderLine('Origin') ?: 'http://127.0.0.1',
            clock: $this->clock,
        );
    }
}
