<?php

declare(strict_types=1);

namespace PanelSuite\Slim\Middleware;

use PanelSuite\Core\Contracts\RequestContext;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\MiddlewareInterface;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Psr7\Response;

/**
 * PSR-15 stateless HMAC CSRF guard tied to RequestContext session (PRD §7).
 * Validates `X-CSRF-Token` on HTML fragment intents and `_csrf` on native `/html/submit` POSTs.
 */
final readonly class PanelCsrfMiddleware implements MiddlewareInterface
{
    public const string TOKEN_ATTR = 'panel_suite.csrf_token';

    public function __construct(
        private string $secret = 'panel-suite-slim-csrf-secret',
        private string $basePath = '/admin-proxy',
    ) {}

    public function tokenForContext(?RequestContext $ctx): string
    {
        $session = $ctx->sessionId ?? 'slim-sess';

        return hash_hmac('sha256', 'ps-csrf|' . $session, $this->secret);
    }

    public function isTokenValid(?RequestContext $ctx, ?string $submitted): bool
    {
        if (! is_string($submitted) || $submitted === '') {
            return false;
        }
        $expected = $this->tokenForContext($ctx);

        return hash_equals($expected, $submitted);
    }

    public function process(ServerRequestInterface $request, RequestHandlerInterface $handler): ResponseInterface
    {
        /** @var RequestContext|null $ctx */
        $ctx = $request->getAttribute(PanelContextMiddleware::CONTEXT_ATTR);
        $token = $this->tokenForContext($ctx);
        $request = $request->withAttribute(self::TOKEN_ATTR, $token);

        $uriPath = $request->getUri()->getPath();
        $base = rtrim($this->basePath, '/');
        $relPath = ($base !== '' && str_starts_with($uriPath, $base)) ? (substr($uriPath, strlen($base)) ?: '/') : $uriPath;
        $method = strtoupper($request->getMethod());

        if ($method === 'POST' && $request->getHeaderLine('X-Panel-Html-Fragment') === '1') {
            $submitted = $request->getHeaderLine('X-CSRF-Token');
            if (! $this->isTokenValid($ctx, $submitted)) {
                $resp = new Response(403);
                $resp->getBody()->write('<div class="ps-alert ps-alert-error" role="alert">Invalid CSRF token.</div>');

                return $resp->withHeader('Content-Type', 'text/html; charset=utf-8');
            }
        }

        if ($method === 'POST' && $relPath === '/html/submit') {
            $parsed = $request->getParsedBody();
            $submitted = is_array($parsed) && is_string($parsed['_csrf'] ?? null) ? $parsed['_csrf'] : '';
            if (! $this->isTokenValid($ctx, $submitted)) {
                $resp = new Response(403);
                $resp->getBody()->write('Invalid CSRF token');

                return $resp->withHeader('Content-Type', 'text/html; charset=utf-8');
            }
        }

        return $handler->handle($request);
    }
}
