<?php

declare(strict_types=1);

namespace PanelSuite\Symfony\Http;

use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\StateStorePort;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Core\Protocol\ReadinessChecker;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\Symfony\View\TwigHtmlPanelRenderer;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Throwable;

/**
 * Symfony HttpKernel controller handling JSON API, Twig HTML SSR/fragment, React SPA host,
 * strict CSP headers, and Symfony Security CSRF enforcement (PRD §2, §7).
 */
final readonly class SymfonyPanelController
{
    public function __construct(
        private PanelDefinition $panel,
        private PanelDispatcher $dispatcher,
        private SymfonyRequestContextFactory $contextFactory,
        private PersistencePort $persistence,
        private StateStorePort $stateStore,
        private SymfonyCsrfGuard $csrfGuard,
        private TwigHtmlPanelRenderer $renderer = new TwigHtmlPanelRenderer,
        private string $basePath = '/admin-proxy',
        private string $runtimeId = 'symfony-httpkernel',
        private ?string $uiHtmlDistDir = null,
        private ?string $reactDistDir = null,
        private string $mode = 'html',
    ) {}

    public function handle(Request $request): Response
    {
        $uriPath = $request->getPathInfo();
        $base = rtrim($this->basePath, '/');
        $relPath = ($base !== '' && str_starts_with($uriPath, $base)) ? (substr($uriPath, strlen($base)) ?: '/') : $uriPath;
        $method = strtoupper($request->getMethod());
        $panelId = $this->panel->id;

        if ($method === 'GET' && $relPath === '/health/live') {
            return new JsonResponse(['status' => 'ok', 'runtime' => $this->runtimeId, 'base_path' => $base]);
        }

        if ($method === 'GET' && $relPath === '/health/ready') {
            $res = (new ReadinessChecker($this->persistence, $this->stateStore))->check();

            return new JsonResponse($res, (int) $res['http_status']);
        }

        if ($method === 'GET' && $relPath === "/panels/{$panelId}/capabilities") {
            return new JsonResponse($this->dispatcher->capabilitiesManifest($this->runtimeId, PHP_VERSION));
        }

        if ($method === 'GET' && $relPath === "/panels/{$panelId}/bootstrap") {
            $corr = (string) ($request->headers->get('X-Correlation-Id') ?: 'req-boot');
            try {
                $ctx = $this->contextFactory->fromHttpRequest($request, $panelId);
                $routeId = (string) $request->query->get('route', 'customers.list');
                $recordId = $request->query->get('record_id');
                $recordId = is_string($recordId) && $recordId !== '' ? $recordId : null;
                $capsRaw = (string) $request->query->get('required_capabilities', '');
                $reqCaps = $capsRaw !== '' ? explode(',', $capsRaw) : [];

                return new JsonResponse($this->dispatcher->bootstrap($ctx, $routeId, $recordId, $reqCaps));
            } catch (ProtocolException $e) {
                return $this->errorJson($e, $corr);
            } catch (Throwable) {
                return $this->errorJson(new ProtocolException(ErrorCode::INTERNAL_ERROR, 'Unexpected server error.'), $corr);
            }
        }

        if ($method === 'POST' && $relPath === "/panels/{$panelId}/intents") {
            $wantsFragment = $request->headers->get('X-Panel-Html-Fragment') === '1';
            if ($wantsFragment && ! $this->csrfGuard->isTokenValid($request->headers->get('X-CSRF-Token'))) {
                return new Response('<div class="ps-alert ps-alert-error" role="alert">Invalid CSRF token.</div>', 403, ['Content-Type' => 'text/html; charset=utf-8']);
            }
            $decoded = json_decode($request->getContent(), true);
            if (! is_array($decoded)) {
                return $this->errorJson(new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'Malformed JSON request body.'), 'req-invalid');
            }
            $reqId = (string) ($decoded['request_id'] ?? 'req-unknown');
            $instId = (string) ($decoded['instance_id'] ?? 'unknown');
            try {
                $ctx = $this->contextFactory->fromHttpRequest($request, $panelId);
                $res = $this->dispatcher->dispatch($ctx, $decoded);
                if (! $wantsFragment) {
                    return new JsonResponse($res);
                }
                $resync = $this->dispatcher->dispatch($ctx, [
                    'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
                    'request_id' => 'frag-' . bin2hex(random_bytes(4)),
                    'panel_id' => $panelId,
                    'instance_id' => $res['instance_id'],
                    'schema_definition_version' => $res['schema_definition_version'] ?? '1.0.0',
                    'base_revision' => $res['revision'],
                    'operation' => 'resync',
                    'target_id' => 'panel/resync',
                    'payload' => [],
                ]);
                $resync['validation_errors'] = $res['validation_errors'] ?? [];
                $resync['effects'] = $res['effects'] ?? [];
                $html = $this->renderer->renderPanelFragment($resync, [
                    'basePath' => $base,
                    'csrfToken' => $this->csrfGuard->getTokenValue(),
                    'user' => $ctx->principal->id ?? '',
                    'tenant' => $ctx->tenant->slug ?? '',
                    'locale' => $ctx->locale,
                ]);

                return new Response($html, 200, ['Content-Type' => 'text/html; charset=utf-8']);
            } catch (ProtocolException $e) {
                if ($wantsFragment) {
                    $errHtml = '<div id="ps-html-root" class="ps-shell"><main class="ps-main"><div class="ps-alert ps-alert-error" role="alert" data-testid="error-banner"><strong>'
                        . htmlspecialchars($e->errorCode->value, ENT_QUOTES, 'UTF-8') . ':</strong> '
                        . htmlspecialchars($e->getMessage(), ENT_QUOTES, 'UTF-8') . '</div></main></div>';

                    return new Response($errHtml, $e->errorCode->httpStatus(), ['Content-Type' => 'text/html; charset=utf-8']);
                }

                return $this->errorJson($e, $reqId, $instId);
            }
        }

        if ($method === 'GET' && $relPath === '/assets/panel-suite-html.min.js' && $this->uiHtmlDistDir !== null) {
            return new Response((string) file_get_contents($this->uiHtmlDistDir . '/panel-suite-html.min.js'), 200, ['Content-Type' => 'application/javascript; charset=utf-8']);
        }
        if ($method === 'GET' && $relPath === '/assets/panel-suite-html.css' && $this->uiHtmlDistDir !== null) {
            return new Response((string) file_get_contents($this->uiHtmlDistDir . '/panel-suite-html.css'), 200, ['Content-Type' => 'text/css; charset=utf-8']);
        }
        if ($method === 'GET' && str_starts_with($relPath, '/assets/') && $this->reactDistDir !== null) {
            $fname = substr($relPath, strlen('/assets/'));
            if (str_contains($fname, '..') || str_contains($fname, '/')) {
                return new Response('Not found', 404);
            }
            $file = $this->reactDistDir . '/assets/' . $fname;
            if (! is_file($file)) {
                return new Response('Not found', 404);
            }
            $mime = str_ends_with($fname, '.js') ? 'application/javascript; charset=utf-8' : (str_ends_with($fname, '.css') ? 'text/css; charset=utf-8' : 'application/octet-stream');

            return new Response((string) file_get_contents($file), 200, ['Content-Type' => $mime]);
        }

        if ($method === 'GET' && $relPath === '/' && $this->mode === 'react' && $this->reactDistDir !== null) {
            $nonce = base64_encode(random_bytes(16));
            $html = (string) file_get_contents($this->reactDistDir . '/index.html');
            $patched = str_replace(
                ['__PS_CSP_NONCE__', '__PS_BASE_PATH__', './assets/', 'src="/assets/', 'href="/assets/', '<script type="module"'],
                [$nonce, $base, "{$base}/assets/", "src=\"{$base}/assets/", "href=\"{$base}/assets/", "<script type=\"module\" nonce=\"{$nonce}\""],
                $html,
            );

            return new Response($patched, 200, [
                'Content-Type' => 'text/html; charset=utf-8',
                'Content-Security-Policy' => "default-src 'self'; script-src 'self' 'nonce-{$nonce}'; style-src 'self' 'nonce-{$nonce}'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
                'X-Content-Type-Options' => 'nosniff',
            ]);
        }

        if ($method === 'GET' && $relPath === '/' && $this->mode === 'html') {
            $user = (string) $request->query->get('user', 'u-admin');
            $tenant = (string) $request->query->get('tenant', 'acme-north');
            $locale = (string) $request->query->get('locale', 'en-US');
            $route = (string) $request->query->get('route', 'customers.list');
            $recordId = $request->query->get('record_id');
            $recordId = is_string($recordId) && $recordId !== '' ? $recordId : null;
            $nonce = base64_encode(random_bytes(16));
            $cspHeaders = [
                'Content-Type' => 'text/html; charset=utf-8',
                'Content-Security-Policy' => "default-src 'self'; script-src 'self' 'nonce-{$nonce}'; style-src 'self' 'nonce-{$nonce}'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
                'X-Content-Type-Options' => 'nosniff',
            ];
            $ctx = $this->contextFactory->fromHttpRequest($request, $panelId, ['user' => $user, 'tenant' => $tenant, 'locale' => $locale]);
            try {
                $boot = $this->dispatcher->bootstrap($ctx, $route, $recordId);
                $doc = $this->renderer->renderDocument($boot, [
                    'basePath' => $base,
                    'csrfToken' => $this->csrfGuard->getTokenValue(),
                    'cspNonce' => $nonce,
                    'user' => $user,
                    'tenant' => $tenant,
                    'locale' => $locale,
                ]);

                return new Response($doc, 200, $cspHeaders);
            } catch (ProtocolException $e) {
                $doc = $this->renderer->renderDocument([
                    'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
                    'request_id' => $ctx->correlationId,
                    'instance_id' => 'err-inst',
                    'revision' => 0,
                    'schema_definition_version' => '1.0.0',
                    'sync_mode' => 'noop',
                    'snapshot' => ['panel' => ['id' => $panelId, 'brand_name' => $this->panel->brandName, 'actor' => ['id' => $user], 'tenant' => ['slug' => $tenant], 'locale' => $locale], 'navigation' => [], 'resource' => null],
                    'validation_errors' => [],
                    'server_mutations' => [],
                    'effects' => [],
                    'error' => ['code' => $e->errorCode->value, 'message' => $e->getMessage(), 'retryable' => $e->errorCode->isRetryable()],
                ], ['basePath' => $base, 'csrfToken' => $this->csrfGuard->getTokenValue(), 'cspNonce' => $nonce, 'user' => $user, 'tenant' => $tenant, 'locale' => $locale]);

                return new Response($doc, $e->errorCode->httpStatus(), $cspHeaders);
            }
        }

        if ($method === 'POST' && $relPath === '/html/submit') {
            if (! $this->csrfGuard->isTokenValid((string) $request->request->get('_csrf', ''))) {
                return new Response('Invalid CSRF token', 403);
            }
            $user = (string) $request->request->get('_user', 'u-admin');
            $tenant = (string) $request->request->get('_tenant', 'acme-north');
            $locale = (string) $request->request->get('_locale', 'en-US');
            $instId = (string) $request->request->get('_instance_id', '');
            $rev = (int) $request->request->get('_revision', 0);
            $targetId = (string) $request->request->get('_target_id', 'page/actions/save');
            $data = $request->request->all('data');
            $ctx = $this->contextFactory->fromHttpRequest($request, $panelId, ['user' => $user, 'tenant' => $tenant, 'locale' => $locale]);

            $res = $this->dispatcher->dispatch($ctx, [
                'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
                'request_id' => 'sf-html-' . bin2hex(random_bytes(4)),
                'panel_id' => $panelId,
                'instance_id' => $instId,
                'schema_definition_version' => $this->panel->schemaDefinitionVersion,
                'base_revision' => $rev,
                'operation' => 'action.call',
                'target_id' => $targetId,
                'idempotency_key' => 'idem-sf-' . bin2hex(random_bytes(6)),
                'payload' => ['data' => $data],
            ]);
            $resync = $this->dispatcher->dispatch($ctx, [
                'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
                'request_id' => 'sf-resync-' . bin2hex(random_bytes(4)),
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

            return new Response(
                $this->renderer->renderDocument($resync, [
                    'basePath' => $base,
                    'csrfToken' => $this->csrfGuard->getTokenValue(),
                    'user' => $user,
                    'tenant' => $tenant,
                    'locale' => $locale,
                ]),
                200,
                ['Content-Type' => 'text/html; charset=utf-8'],
            );
        }

        return new Response('Not found', 404);
    }

    private function errorJson(ProtocolException $e, string $requestId, string $instanceId = 'unknown'): JsonResponse
    {
        return new JsonResponse([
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
