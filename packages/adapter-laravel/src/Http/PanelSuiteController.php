<?php

declare(strict_types=1);

namespace PanelSuite\Laravel\Http;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\StateStorePort;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use Throwable;

final readonly class PanelSuiteController
{
    public function __construct(
        private PanelDispatcher $dispatcher,
        private RequestContextFactory $contextFactory,
        private PersistencePort $persistence,
        private StateStorePort $stateStore,
        private string $runtimeId = 'php-fpm',
    ) {}

    public function capabilities(): JsonResponse
    {
        return new JsonResponse($this->dispatcher->capabilitiesManifest($this->runtimeId, PHP_VERSION), 200);
    }

    public function bootstrap(Request $request, string $panelId): JsonResponse
    {
        try {
            $ctx = $this->contextFactory->fromHttpRequest($request, $panelId);
            $routeId = (string) $request->query('route', 'customers.list');
            $recordId = $request->query('record_id');
            $recordId = is_string($recordId) && $recordId !== '' ? $recordId : null;

            $reqCapsHeader = $request->query('required_capabilities', '');
            $reqCaps = is_string($reqCapsHeader) && $reqCapsHeader !== '' ? explode(',', $reqCapsHeader) : [];

            $res = $this->dispatcher->bootstrap($ctx, $routeId, $recordId, $reqCaps);

            return new JsonResponse($res, 200);
        } catch (ProtocolException $e) {
            return $this->errorResponse($e, (string) ($request->header('X-Correlation-Id') ?: 'req-err'));
        } catch (Throwable $e) {
            return $this->errorResponse(
                new ProtocolException(ErrorCode::INTERNAL_ERROR, 'Unexpected server error.'),
                (string) ($request->header('X-Correlation-Id') ?: 'req-err'),
            );
        }
    }

    public function intent(Request $request, string $panelId): JsonResponse
    {
        $rawBody = $request->getContent();
        $decoded = json_decode($rawBody, true);
        if (! is_array($decoded)) {
            return $this->errorResponse(
                new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'Malformed JSON request body.'),
                'req-invalid',
            );
        }

        $requestId = (string) ($decoded['request_id'] ?? 'req-unknown');
        $instanceId = (string) ($decoded['instance_id'] ?? 'unknown');

        try {
            $ctx = $this->contextFactory->fromHttpRequest($request, $panelId);
            $res = $this->dispatcher->dispatch($ctx, $decoded);

            return new JsonResponse($res, 200);
        } catch (ProtocolException $e) {
            return $this->errorResponse($e, $requestId, $instanceId);
        } catch (Throwable $e) {
            return $this->errorResponse(
                new ProtocolException(ErrorCode::INTERNAL_ERROR, 'Unexpected server error.'),
                $requestId,
                $instanceId,
            );
        }
    }

    public function healthLive(): JsonResponse
    {
        return new JsonResponse(['status' => 'ok', 'runtime' => $this->runtimeId], 200);
    }

    public function healthReady(): JsonResponse
    {
        $dbOk = $this->persistence->healthCheck();
        $stateOk = $this->stateStore->healthCheck();
        $status = ($dbOk && $stateOk) ? 200 : 503;

        return new JsonResponse([
            'status' => $status === 200 ? 'ready' : 'unavailable',
            'checks' => [
                'persistence' => $dbOk,
                'state_store' => $stateOk,
            ],
        ], $status);
    }

    private function errorResponse(ProtocolException $e, string $requestId, string $instanceId = 'bootstrap-error'): JsonResponse
    {
        return new JsonResponse([
            'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
            'request_id' => $requestId,
            'instance_id' => $instanceId,
            'revision' => 0,
            'schema_definition_version' => '1.0.0',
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
