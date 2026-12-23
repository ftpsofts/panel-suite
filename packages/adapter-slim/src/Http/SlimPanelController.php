<?php

declare(strict_types=1);

namespace PanelSuite\Slim\Http;

use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\StateStorePort;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Core\Protocol\ReadinessChecker;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\RenderHtml\HtmlPanelRenderer;
use PanelSuite\Slim\Middleware\PanelContextMiddleware;
use PanelSuite\Slim\Middleware\PanelCsrfMiddleware;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Slim\Psr7\Response;
use Throwable;

/**
 * Slim 4 PSR-7 request handler sharing one canonical PanelDispatcher across JSON API,
 * native PHP HTML SSR/fragments (`ui-html`), and mixed-kit React SPA (`ui-react`).
 */
final readonly class SlimPanelController
{
    public function __construct(
        private PanelDefinition $panel,
        private PanelDispatcher $dispatcher,
        private PanelContextMiddleware $contextMiddleware,
        private PersistencePort $persistence,
        private StateStorePort $stateStore,
        private HtmlPanelRenderer $renderer = new HtmlPanelRenderer,
        private string $basePath = '/admin-proxy',
        private string $runtimeId = 'slim-psr7',
        private ?string $uiHtmlDistDir = null,
        private ?string $reactDistDir = null,
        private string $mode = 'html',
    ) {}

    public function handle(ServerRequestInterface $request): ResponseInterface
    {
        $uriPath = $request->getUri()->getPath();
        $base = rtrim($this->basePath, '/');
        $relPath = ($base !== '' && str_starts_with($uriPath, $base)) ? (substr($uriPath, strlen($base)) ?: '/') : $uriPath;
        $method = strtoupper($request->getMethod());
        $panelId = $this->panel->id;
        $query = $request->getQueryParams();

        if ($method === 'GET' && $relPath === '/health/live') {
            return $this->json(['status' => 'ok', 'runtime' => $this->runtimeId, 'base_path' => $base]);
        }

        if ($method === 'GET' && $relPath === '/health/ready') {
            $res = (new ReadinessChecker($this->persistence, $this->stateStore))->check();

            return $this->json($res, (int) $res['http_status']);
        }

        if ($method === 'GET' && $relPath === "/panels/{$panelId}/capabilities") {
            return $this->json($this->dispatcher->capabilitiesManifest($this->runtimeId, PHP_VERSION));
        }

        /** @var RequestContext|null $ctx */
        $ctx = $request->getAttribute(PanelContextMiddleware::CONTEXT_ATTR);
        $csrfToken = (string) ($request->getAttribute(PanelCsrfMiddleware::TOKEN_ATTR) ?? '');

        if ($method === 'GET' && $relPath === "/panels/{$panelId}/bootstrap") {
            $corr = $request->getHeaderLine('X-Correlation-Id') ?: 'req-boot';
            try {
                if ($ctx === null) {
                    $ctx = $this->contextMiddleware->buildContext($request);
                }
                $routeId = is_string($query['route'] ?? null) ? $query['route'] : 'customers.list';
                $recordId = is_string($query['record_id'] ?? null) && $query['record_id'] !== '' ? $query['record_id'] : null;
                $capsRaw = is_string($query['required_capabilities'] ?? null) ? $query['required_capabilities'] : '';
                $reqCaps = $capsRaw !== '' ? explode(',', $capsRaw) : [];

                return $this->json($this->dispatcher->bootstrap($ctx, $routeId, $recordId, $reqCaps));
            } catch (ProtocolException $e) {
                return $this->errorJson($e, $corr);
            } catch (Throwable) {
                return $this->errorJson(new ProtocolException(ErrorCode::INTERNAL_ERROR, 'Unexpected server error.'), $corr);
            }
        }

        if ($method === 'POST' && $relPath === "/panels/{$panelId}/intents") {
            $wantsFragment = $request->getHeaderLine('X-Panel-Html-Fragment') === '1';
            $raw = (string) $request->getBody();
            $decoded = json_decode($raw, true);
            if (! is_array($decoded)) {
                return $this->errorJson(new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'Malformed JSON request body.'), 'req-invalid');
            }
            $reqId = (string) ($decoded['request_id'] ?? 'req-unknown');
            $instId = (string) ($decoded['instance_id'] ?? 'unknown');

            try {
                if ($ctx === null) {
                    $ctx = $this->contextMiddleware->buildContext($request);
                }
                $res = $this->dispatcher->dispatch($ctx, $decoded);
                if (! $wantsFragment) {
                    return $this->json($res);
                }
                $resync = $this->dispatcher->dispatch($ctx, [
                    'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
                    'request_id' => 'frag-' . bin2hex(random_bytes(4)),
                    'panel_id' => $panelId,
                    'instance_id' => $res['instance_id'],
                    'schema_definition_version' => $res['schema_definition_version'] ?? $this->panel->schemaDefinitionVersion,
                    'base_revision' => $res['revision'],
                    'operation' => 'resync',
                    'target_id' => 'panel/resync',
                    'payload' => [],
                ]);
                $resync['validation_errors'] = $res['validation_errors'] ?? [];
                $resync['effects'] = $res['effects'] ?? [];
                $html = $this->renderer->renderPanelFragment($resync, [
                    'basePath' => $base,
                    'csrfToken' => $csrfToken,
                    'user' => $ctx->principal->id ?? '',
                    'tenant' => $ctx->tenant->slug ?? '',
                    'locale' => $ctx->locale,
                ]);

                return $this->html($html, 200);
            } catch (ProtocolException $e) {
                if ($wantsFragment) {
                    $errHtml = '<div id="ps-html-root" class="ps-shell"><main class="ps-main"><div class="ps-alert ps-alert-error" role="alert" data-testid="error-banner"><strong>'
                        . htmlspecialchars($e->errorCode->value, ENT_QUOTES, 'UTF-8') . ':</strong> '
                        . htmlspecialchars($e->getMessage(), ENT_QUOTES, 'UTF-8') . '</div></main></div>';

                    return $this->html($errHtml, $e->errorCode->httpStatus());
                }

                return $this->errorJson($e, $reqId, $instId);
            }
        }

        if ($method === 'GET' && $relPath === '/assets/panel-suite-html.min.js' && $this->uiHtmlDistDir !== null) {
            return $this->text((string) file_get_contents($this->uiHtmlDistDir . '/panel-suite-html.min.js'), 'application/javascript; charset=utf-8');
        }
        if ($method === 'GET' && $relPath === '/assets/panel-suite-html.css' && $this->uiHtmlDistDir !== null) {
            return $this->text((string) file_get_contents($this->uiHtmlDistDir . '/panel-suite-html.css'), 'text/css; charset=utf-8');
        }
        if ($method === 'GET' && str_starts_with($relPath, '/assets/') && $this->reactDistDir !== null) {
            $fname = substr($relPath, strlen('/assets/'));
            if (str_contains($fname, '..') || str_contains($fname, '/')) {
                return $this->text('Not found', 'text/plain; charset=utf-8', 404);
            }
            $file = $this->reactDistDir . '/assets/' . $fname;
            if (! is_file($file)) {
                return $this->text('Not found', 'text/plain; charset=utf-8', 404);
            }
            $mime = str_ends_with($fname, '.js') ? 'application/javascript; charset=utf-8' : (str_ends_with($fname, '.css') ? 'text/css; charset=utf-8' : 'application/octet-stream');

            return $this->text((string) file_get_contents($file), $mime);
        }

        if ($method === 'GET' && $relPath === '/' && $this->mode === 'react' && $this->reactDistDir !== null) {
            $nonce = base64_encode(random_bytes(16));
            $html = (string) file_get_contents($this->reactDistDir . '/index.html');
            $patched = str_replace(
                ['__PS_CSP_NONCE__', '__PS_BASE_PATH__', './assets/', 'src="/assets/', 'href="/assets/', '<script type="module"'],
                [$nonce, $base, "{$base}/assets/", "src=\"{$base}/assets/", "href=\"{$base}/assets/", "<script type=\"module\" nonce=\"{$nonce}\""],
                $html,
            );

            return $this->htmlWithCsp($patched, $nonce);
        }

        if ($method === 'GET' && $relPath === '/' && $this->mode === 'html') {
            $user = is_string($query['user'] ?? null) ? $query['user'] : 'u-admin';
            $tenant = is_string($query['tenant'] ?? null) ? $query['tenant'] : 'acme-north';
            $locale = is_string($query['locale'] ?? null) ? $query['locale'] : 'en-US';
            $route = is_string($query['route'] ?? null) ? $query['route'] : 'customers.list';
            $recordId = is_string($query['record_id'] ?? null) && $query['record_id'] !== '' ? $query['record_id'] : null;
            $nonce = base64_encode(random_bytes(16));
            $htmlCtx = $ctx ?? $this->contextMiddleware->buildContext($request, ['user' => $user, 'tenant' => $tenant, 'locale' => $locale]);
            $docCsrf = $csrfToken !== '' ? $csrfToken : hash_hmac('sha256', 'ps-csrf|' . ($htmlCtx->sessionId ?? 'slim-sess'), 'panel-suite-slim-csrf-secret');

            try {
                $boot = $this->dispatcher->bootstrap($htmlCtx, $route, $recordId);
                $doc = $this->renderer->renderDocument($boot, [
                    'basePath' => $base,
                    'csrfToken' => $docCsrf,
                    'cspNonce' => $nonce,
                    'user' => $user,
                    'tenant' => $tenant,
                    'locale' => $locale,
                ]);

                return $this->htmlWithCsp($doc, $nonce);
            } catch (ProtocolException $e) {
                $doc = $this->renderer->renderDocument([
                    'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
                    'request_id' => $htmlCtx->correlationId,
                    'instance_id' => 'err-inst',
                    'revision' => 0,
                    'schema_definition_version' => $this->panel->schemaDefinitionVersion,
                    'sync_mode' => 'noop',
                    'snapshot' => ['panel' => ['id' => $panelId, 'brand_name' => $this->panel->brandName, 'actor' => ['id' => $user], 'tenant' => ['slug' => $tenant], 'locale' => $locale], 'navigation' => [], 'resource' => null],
                    'validation_errors' => [],
                    'server_mutations' => [],
                    'effects' => [],
                    'error' => ['code' => $e->errorCode->value, 'message' => $e->getMessage(), 'retryable' => $e->errorCode->isRetryable()],
                ], ['basePath' => $base, 'csrfToken' => $docCsrf, 'cspNonce' => $nonce, 'user' => $user, 'tenant' => $tenant, 'locale' => $locale]);

                return $this->htmlWithCsp($doc, $nonce, $e->errorCode->httpStatus());
            }
        }

        if ($method === 'POST' && $relPath === '/html/submit') {
            $parsed = is_array($request->getParsedBody()) ? $request->getParsedBody() : [];
            $user = is_string($parsed['_user'] ?? null) ? $parsed['_user'] : 'u-admin';
            $tenant = is_string($parsed['_tenant'] ?? null) ? $parsed['_tenant'] : 'acme-north';
            $locale = is_string($parsed['_locale'] ?? null) ? $parsed['_locale'] : 'en-US';
            $instId = is_string($parsed['_instance_id'] ?? null) ? $parsed['_instance_id'] : '';
            $rev = (int) ($parsed['_revision'] ?? 0);
            $targetId = is_string($parsed['_target_id'] ?? null) ? $parsed['_target_id'] : 'page/actions/save';
            $data = is_array($parsed['data'] ?? null) ? $parsed['data'] : [];
            $submitCtx = $this->contextMiddleware->buildContext($request, ['user' => $user, 'tenant' => $tenant, 'locale' => $locale]);

            $res = $this->dispatcher->dispatch($submitCtx, [
                'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
                'request_id' => 'slim-html-' . bin2hex(random_bytes(4)),
                'panel_id' => $panelId,
                'instance_id' => $instId,
                'schema_definition_version' => $this->panel->schemaDefinitionVersion,
                'base_revision' => $rev,
                'operation' => 'action.call',
                'target_id' => $targetId,
                'idempotency_key' => 'idem-slim-' . bin2hex(random_bytes(6)),
                'payload' => ['data' => $data],
            ]);
            $resync = $this->dispatcher->dispatch($submitCtx, [
                'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
                'request_id' => 'slim-resync-' . bin2hex(random_bytes(4)),
                'panel_id' => $panelId,
                'instance_id' => $instId,
                'schema_definition_version' => $this->panel->schemaDefinitionVersion,
                'base_revision' => $res['revision'],
                'operation' => 'resync',
                'target_id' => 'panel/resync',
                'payload' => [],
            ]);
            $resync['validation_errors'] = $res['validation_errors'] ?? [];
            $resync['effects'] = $res['effects'] ?? [];

            return $this->html(
                $this->renderer->renderDocument($resync, [
                    'basePath' => $base,
                    'csrfToken' => $csrfToken,
                    'user' => $user,
                    'tenant' => $tenant,
                    'locale' => $locale,
                ]),
                200,
            );
        }

        return $this->text('Not found', 'text/plain; charset=utf-8', 404);
    }

    /**
     * @param  array<string, mixed>  $data
     */
    private function json(array $data, int $status = 200): ResponseInterface
    {
        $resp = new Response($status);
        $resp->getBody()->write(json_encode($data, JSON_THROW_ON_ERROR));

        return $resp->withHeader('Content-Type', 'application/json; charset=utf-8');
    }

    private function html(string $body, int $status = 200): ResponseInterface
    {
        $resp = new Response($status);
        $resp->getBody()->write($body);

        return $resp->withHeader('Content-Type', 'text/html; charset=utf-8');
    }

    private function htmlWithCsp(string $body, string $nonce, int $status = 200): ResponseInterface
    {
        return $this->html($body, $status)
            ->withHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'nonce-{$nonce}'; style-src 'self' 'nonce-{$nonce}'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'")
            ->withHeader('X-Content-Type-Options', 'nosniff');
    }

    private function text(string $body, string $mime, int $status = 200): ResponseInterface
    {
        $resp = new Response($status);
        $resp->getBody()->write($body);

        return $resp->withHeader('Content-Type', $mime);
    }

    private function errorJson(ProtocolException $e, string $requestId, string $instanceId = 'unknown'): ResponseInterface
    {
        return $this->json([
            'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
            'request_id' => $requestId,
            'instance_id' => $instanceId,
            'revision' => 0,
            'schema_definition_version' => $this->panel->schemaDefinitionVersion,
            'sync_mode' => 'noop',
            'validation_errors' => $e->validationErrors,
            'server_mutations' => [],
            'effects' => [],
            'error' => [
                'code' => $e->errorCode->value,
                'message' => $e->getMessage(),
                'retryable' => $e->errorCode->isRetryable(),
            ],
        ], $e->errorCode->httpStatus());
    }
}
