<?php

declare(strict_types=1);

namespace PanelSuite\Core\Protocol;

use Closure;
use PanelSuite\Core\Contracts\IdempotencyLedgerPort;
use PanelSuite\Core\Contracts\LockPort;
use PanelSuite\Core\Contracts\OutboxPort;
use PanelSuite\Core\Contracts\PanelInstance;
use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\PolicyPort;
use PanelSuite\Core\Contracts\RelationalPersistencePort;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\SoftDeletePersistencePort;
use PanelSuite\Core\Contracts\StateStorePort;
use PanelSuite\Core\Contracts\StoragePort;
use PanelSuite\Core\Contracts\TableQuery;
use PanelSuite\Core\Contracts\TenantDirectoryPort;
use PanelSuite\Core\Formatting\DisplayFormatter;
use PanelSuite\Core\Formatting\InputParser;
use PanelSuite\Core\Plugins\ExtensionHookRegistry;
use PanelSuite\Core\Schema\ExprAst;
use PanelSuite\Core\Schema\FieldDefinition;
use PanelSuite\Core\Schema\Get;
use PanelSuite\Core\Schema\LayoutContainer;
use PanelSuite\Core\Schema\MutationJournal;
use PanelSuite\Core\Schema\NodeId;
use PanelSuite\Core\Schema\PageDefinition;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\Core\Schema\RepeaterStateEngine;
use PanelSuite\Core\Schema\ResourceDefinition;
use PanelSuite\Core\Schema\RichTextProcessor;
use PanelSuite\Core\Schema\Set;
use PanelSuite\Core\Schema\WidgetDefinition;
use PanelSuite\Core\Storage\UploadLifecycleService;
use Throwable;

/**
 * Language-neutral protocol dispatcher (ADR-0001, ADR-0002, ADR-0003).
 */
final class PanelDispatcher
{
    public const string PROTOCOL_VERSION = '1.0.0';

    public const int MAX_CASCADE_DEPTH = 32;

    public const int INSTANCE_TTL_MS = 3_600_000;

    private DisplayFormatter $formatter;

    private InputParser $inputParser;

    private RepeaterStateEngine $repeaterEngine;

    private RichTextProcessor $richTextProcessor;

    private GlobalSearchService $globalSearch;

    private ?UploadLifecycleService $uploadService;

    public function __construct(
        private readonly PanelDefinition $panel,
        private readonly PersistencePort $persistence,
        private readonly StateStorePort $stateStore,
        private readonly IdempotencyLedgerPort $idempotency,
        private readonly PolicyPort $policy,
        ?DisplayFormatter $formatter = null,
        ?InputParser $inputParser = null,
        private readonly ?StoragePort $storage = null,
        private readonly ?LockPort $lock = null,
        ?UploadLifecycleService $uploadService = null,
        ?RichTextProcessor $richTextProcessor = null,
        private readonly ?ExtensionHookRegistry $extensions = null,
        private readonly ?OutboxPort $outbox = null,
        private ?Closure $afterDbCommitHook = null,
    ) {
        $this->formatter = $formatter ?? new DisplayFormatter;
        $this->inputParser = $inputParser ?? new InputParser;
        $this->repeaterEngine = new RepeaterStateEngine;
        $this->richTextProcessor = $richTextProcessor ?? new RichTextProcessor($this->persistence);
        $this->globalSearch = new GlobalSearchService;
        $this->uploadService = $uploadService ?? ($this->storage !== null
            ? new UploadLifecycleService($this->persistence, $this->storage, $this->idempotency, $this->lock)
            : null);
        $this->validateBootCapabilities();
    }

    public function setAfterDbCommitHook(?Closure $hook): void
    {
        $this->afterDbCommitHook = $hook;
    }

    public function validateBootCapabilities(): void
    {
        $caps = $this->persistence->capabilities();
        foreach ($this->panel->requiredCapabilities as $req) {
            if (! $caps->supports($req)) {
                throw new ProtocolException(
                    ErrorCode::CAPABILITY_UNSUPPORTED,
                    "Panel '{$this->panel->id}' requires unsupported capability: {$req}",
                );
            }
        }
        foreach ($this->panel->widgets as $widget) {
            if ($widget instanceof WidgetDefinition) {
                foreach ($widget->requiredCapabilities as $req) {
                    if (! $caps->supports($req)) {
                        throw new ProtocolException(
                            ErrorCode::CAPABILITY_UNSUPPORTED,
                            "Widget '{$widget->id}' requires unsupported capability: {$req}",
                        );
                    }
                }
            }
        }
        foreach ($this->panel->resources as $resource) {
            foreach ($resource->requiredCapabilities as $req) {
                if (! $caps->supports($req)) {
                    throw new ProtocolException(
                        ErrorCode::CAPABILITY_UNSUPPORTED,
                        "Resource '{$resource->slug}' requires unsupported capability: {$req}",
                    );
                }
            }
        }
    }


    /**
     * @return array<string, mixed>
     */
    public function capabilitiesManifest(string $runtimeId = 'php-fpm', string $runtimeVersion = PHP_VERSION): array
    {
        $isLongLived = in_array($runtimeId, ['openswoole', 'roadrunner', 'frankenphp', 'swoole'], true);

        return [
            'schema_version' => '1.0.0',
            'protocol_version' => self::PROTOCOL_VERSION,
            'required_capabilities' => $this->panel->requiredCapabilities,
            'optional_capabilities' => ['ui.react', 'persistence.transactions.acid_transactions'],
            'persistence' => $this->persistence->capabilities()->toArray(),
            'runtime' => [
                'language' => 'php',
                'runtime_id' => $runtimeId,
                'runtime_version' => $runtimeVersion,
                'execution_model' => $runtimeId === 'openswoole' ? 'coroutine-concurrent' : ($isLongLived ? 'long-lived-worker' : 'request-per-process'),
                'shared_state_store' => true,
                'distributed_locks_fencing' => $this->lock !== null,
                'background_jobs' => true,
                'context_isolation_verified' => true,
            ],
            'transport' => [
                'http' => true,
                'websocket' => true,
                'sse' => false,
                'max_payload_bytes' => PayloadGuard::MAX_PAYLOAD_BYTES,
                'max_json_depth' => PayloadGuard::MAX_DEPTH,
            ],
            'storage' => [
                'streaming_proxy' => $this->storage !== null,
                'presigned_multipart' => false,
                'quarantine_isolation' => $this->storage !== null,
                'malware_scanner_hook' => $this->storage !== null,
                'max_streaming_bytes' => UploadLifecycleService::MAX_BYTES,
            ],
            'ui' => [
                'host' => 'react',
                'ssr_supported' => false,
                'bundler_required' => true,
                'component_packs' => [
                    [
                        'id' => '@ftpsofts/panel-suite-components-react-shadcn',
                        'version' => '0.1.0',
                        'license' => 'MIT',
                        'supports_ssr' => false,
                        'supported_nodes' => ['text', 'email', 'decimal', 'select', 'date', 'textarea', 'checkbox', 'table', 'action'],
                    ],
                ],
                'allowed_dynamic_components' => [],
            ],
        ];
    }

    /**
     * @param  list<string>  $requiredCapabilities
     * @return array<string, mixed>
     */
    public function bootstrap(
        RequestContext $ctx,
        string $routeId,
        ?string $recordId = null,
        array $requiredCapabilities = [],
        ?string $requestedInstanceId = null,
    ): array {
        $this->assertAuthorizedPanelAndTenant($ctx);
        $this->assertRequiredCapabilities($requiredCapabilities);

        $instanceId = $requestedInstanceId ?? $this->generateInstanceId($ctx);
        $state = $this->buildInitialState($ctx, $routeId, $recordId);
        $snapshot = $this->buildSnapshot($ctx, $routeId, $recordId, $state);

        $instance = new PanelInstance(
            instanceId: $instanceId,
            panelId: $this->panel->id,
            tenantId: $ctx->tenantId(),
            principalId: $ctx->actorId(),
            sessionId: $ctx->sessionId,
            routeId: $routeId,
            schemaDefinitionVersion: $this->panel->schemaDefinitionVersion,
            revision: 1,
            state: $state,
            lastSnapshot: $snapshot,
            expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
        );
        $this->stateStore->create($instance);

        return $this->responseEnvelope(
            requestId: $ctx->correlationId,
            instanceId: $instanceId,
            revision: 1,
            syncMode: 'snapshot',
            snapshot: $snapshot,
        );
    }

    /**
     * @param  array<string, mixed>  $request
     * @return array<string, mixed>
     */
    public function dispatch(RequestContext $ctx, array $request): array
    {
        PayloadGuard::assertSafe($request);
        $this->assertAuthorizedPanelAndTenant($ctx);

        $requestId = (string) ($request['request_id'] ?? $ctx->correlationId);
        $protocolVersion = (string) ($request['protocol_version'] ?? '');
        if ($protocolVersion !== self::PROTOCOL_VERSION) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Unsupported protocol version: {$protocolVersion}");
        }

        $panelId = (string) ($request['panel_id'] ?? '');
        if ($panelId !== $this->panel->id) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Panel mismatch.');
        }

        $reqCaps = is_array($request['required_capabilities'] ?? null) ? $request['required_capabilities'] : [];
        $this->assertRequiredCapabilities($reqCaps);

        $operation = (string) ($request['operation'] ?? '');
        if ($operation === 'ping') {
            return $this->responseEnvelope(
                requestId: $requestId,
                instanceId: (string) ($request['instance_id'] ?? 'ping-instance'),
                revision: (int) ($request['base_revision'] ?? 0),
                syncMode: 'noop',
            );
        }

        $instanceId = (string) ($request['instance_id'] ?? '');
        $instance = $this->stateStore->load($instanceId);
        if ($instance === null) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, 'Panel instance not found or expired.');
        }

        $this->assertInstanceBinding($ctx, $instance);

        $schemaVersion = (string) ($request['schema_definition_version'] ?? '');
        if ($schemaVersion !== $instance->schemaDefinitionVersion) {
            throw new ProtocolException(ErrorCode::SCHEMA_VERSION_STALE, 'Schema definition version mismatch; resync required.');
        }

        if ($operation === 'resync') {
            $snapshot = $this->buildSnapshot($ctx, $instance->routeId, $instance->state['record_id'] ?? null, $instance->state);
            $next = new PanelInstance(
                instanceId: $instance->instanceId,
                panelId: $instance->panelId,
                tenantId: $instance->tenantId,
                principalId: $instance->principalId,
                sessionId: $instance->sessionId,
                routeId: $instance->routeId,
                schemaDefinitionVersion: $instance->schemaDefinitionVersion,
                revision: $instance->revision,
                state: $instance->state,
                lastSnapshot: $snapshot,
                expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
            );
            $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $next);

            return $this->responseEnvelope(
                requestId: $requestId,
                instanceId: $instance->instanceId,
                revision: $instance->revision,
                syncMode: 'snapshot',
                snapshot: $snapshot,
            );
        }

        $baseRevision = $request['base_revision'] ?? null;
        if (! is_int($baseRevision) || $baseRevision !== $instance->revision) {
            throw new ProtocolException(
                ErrorCode::REVISION_CONFLICT,
                "Stale base_revision {$baseRevision}; current revision is {$instance->revision}.",
            );
        }

        $targetId = (string) ($request['target_id'] ?? '');
        $payload = is_array($request['payload'] ?? null) ? $request['payload'] : [];

        return match ($operation) {
            'field.update', 'field.blur' => $this->handleFieldUpdate($ctx, $instance, $requestId, $targetId, $payload, $request['edit_seq'] ?? null),
            'repeater.add', 'repeater.add_between', 'repeater.clone', 'repeater.delete', 'repeater.reorder' => $this->handleRepeaterIntent($ctx, $instance, $requestId, $operation, $targetId, $payload),
            'upload.grant' => $this->handleUploadGrant($ctx, $instance, $requestId, $targetId, $payload, $request['idempotency_key'] ?? null),
            'upload.finalize' => $this->handleUploadFinalize($ctx, $instance, $requestId, $targetId, $payload, $request['idempotency_key'] ?? null),
            'action.mount' => $this->handleActionMount($ctx, $instance, $requestId, $targetId, $payload),
            'action.step' => $this->handleActionStep($ctx, $instance, $requestId, $targetId, $payload),
            'action.cancel' => $this->handleActionCancel($ctx, $instance, $requestId, $targetId),
            'table.query' => $this->handleTableQuery($ctx, $instance, $requestId, $payload),
            'table.select' => $this->handleTableSelect($ctx, $instance, $requestId, $payload),
            'table.reorder' => $this->handleTableReorder($ctx, $instance, $requestId, $payload),
            'search.query' => $this->handleSearchQuery($ctx, $instance, $requestId, $payload),
            'action.call' => $this->handleActionCall($ctx, $instance, $requestId, $targetId, $payload, $request['idempotency_key'] ?? null),
            default => throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Unsupported operation: {$operation}"),
        };
    }

    private function assertAuthorizedPanelAndTenant(RequestContext $ctx): void
    {
        if (! $this->isOriginAllowed($ctx->trustedOrigin)) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, "Untrusted origin for panel '{$this->panel->id}': {$ctx->trustedOrigin}");
        }
        if ($ctx->principal === null) {
            throw new ProtocolException(ErrorCode::UNAUTHENTICATED, 'Authentication required.');
        }
        if (! $this->policy->canAccessPanel($ctx, $this->panel->id)) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Access to panel denied.');
        }
        if ($this->panel->tenancyRequired && $ctx->tenantId() === null) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Tenant context is required.');
        }
        if ($ctx->tenantId() !== null && ! $this->policy->canAccessTenant($ctx, $ctx->tenantId())) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Access to tenant denied.');
        }
    }

    private function isOriginAllowed(string $origin): bool
    {
        if ($this->panel->allowedOrigins === [] || in_array('*', $this->panel->allowedOrigins, true)) {
            return true;
        }
        if (in_array($origin, $this->panel->allowedOrigins, true)) {
            return true;
        }
        $reqHost = parse_url($origin, PHP_URL_HOST);
        $reqScheme = parse_url($origin, PHP_URL_SCHEME);
        foreach ($this->panel->allowedOrigins as $allowed) {
            $allowedHost = parse_url($allowed, PHP_URL_HOST);
            $allowedScheme = parse_url($allowed, PHP_URL_SCHEME);
            $allowedPort = parse_url($allowed, PHP_URL_PORT);
            if ($allowedPort === null && $reqHost !== null && $reqHost === $allowedHost && $reqScheme === $allowedScheme) {
                return true;
            }
            if ($allowedHost === 'localhost' && $reqHost === '127.0.0.1' && $allowedPort === null && $reqScheme === $allowedScheme) {
                return true;
            }
        }

        return false;
    }

    /**
     * @param  list<mixed>  $required
     */
    private function assertRequiredCapabilities(array $required): void
    {
        $caps = $this->persistence->capabilities();
        foreach ($required as $cap) {
            if (! is_string($cap)) {
                throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'Unsupported required capability: invalid');
            }
            if ($cap === 'ui.react' || $cap === 'ui.html') {
                continue;
            }
            if ($cap === 'storage.quarantine_isolation' && $this->storage !== null) {
                continue;
            }
            if (! $caps->supports($cap)) {
                throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, "Unsupported required capability: {$cap}");
            }
        }
    }


    private function assertInstanceBinding(RequestContext $ctx, PanelInstance $instance): void
    {
        if (($instance->state['invalidated_tenant_switch'] ?? false) === true) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Instance invalidated after tenant switch.');
        }
        if ($instance->panelId !== $this->panel->id) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Instance panel binding mismatch.');
        }
        if ($instance->tenantId !== $ctx->tenantId()) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Cross-tenant instance access denied.');
        }
        if ($instance->principalId !== $ctx->actorId()) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Cross-principal instance access denied.');
        }
        if ($instance->sessionId !== null && $ctx->sessionId !== null && $instance->sessionId !== $ctx->sessionId) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Session mismatch.');
        }
        if ($ctx->clock->nowMillis() > $instance->expiresAtEpochMs) {
            $this->stateStore->delete($instance->instanceId);
            throw new ProtocolException(ErrorCode::UNAUTHENTICATED, 'Panel instance expired.');
        }
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<string, mixed>
     */
    private function handleFieldUpdate(
        RequestContext $ctx,
        PanelInstance $instance,
        string $requestId,
        string $targetId,
        array $payload,
        mixed $editSeq,
    ): array {
        [$resource, $mode, $recordId] = $this->resolveRoute($instance->routeId, $instance->state['record_id'] ?? null);
        $ability = $mode === 'create' ? 'create' : 'update';
        $record = $recordId !== null ? $this->persistence->findScopedRecord($ctx, $resource->slug, $recordId) : null;
        if ($recordId !== null && $record === null) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, 'Record not found.');
        }
        if (! $this->policy->authorize($ctx, $resource->slug, $ability, $record)) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Forbidden.');
        }

        $state = $instance->state;
        $form = is_array($state['form'] ?? null) ? $state['form'] : [];
        $serverMutations = [];
        $nextRev = $instance->revision + 1;

        $segments = $this->parseFormPath($targetId);
        if (count($segments) > 1) {
            $value = $payload['value'] ?? null;
            $this->updateNestedField($ctx, $resource, $form, $segments, $value, $serverMutations, $nextRev);
        } else {
            $fieldName = NodeId::extractFieldName($targetId);
            $field = $resource->findField($fieldName);
            if ($field === null || ! $field->writable || $field->readonly) {
                throw new ProtocolException(ErrorCode::FORBIDDEN, "Field '{$fieldName}' is not writable.");
            }
            if ($field->disabledWhenAst !== null && ExprAst::evaluate($field->disabledWhenAst, $form)) {
                throw new ProtocolException(ErrorCode::FORBIDDEN, "Field '{$fieldName}' is currently disabled.");
            }

            $value = $payload['value'] ?? null;
            if ($field->type === 'decimal' && $value !== null && $value !== '') {
                try {
                    $value = $this->inputParser->parseDecimal($value, $ctx);
                } catch (ProtocolException) {
                    // Keep unparsed draft in state so validation reports the localized parse error cleanly
                }
            }
            $form[$fieldName] = $value;

            $this->runReactiveCallbacks($resource, $field, $value, $form, $serverMutations, $nextRev);
        }

        $state['form'] = $form;
        $nextSnapshot = $this->buildSnapshot($ctx, $instance->routeId, $recordId, $state);
        $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);

        $nextInstance = new PanelInstance(
            instanceId: $instance->instanceId,
            panelId: $instance->panelId,
            tenantId: $instance->tenantId,
            principalId: $instance->principalId,
            sessionId: $instance->sessionId,
            routeId: $instance->routeId,
            schemaDefinitionVersion: $instance->schemaDefinitionVersion,
            revision: $nextRev,
            state: $state,
            lastSnapshot: $nextSnapshot,
            expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
        );

        if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
            throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
        }

        $ack = [];
        if (is_int($editSeq)) {
            $ack[$targetId] = $editSeq;
        }

        return $this->responseEnvelope(
            requestId: $requestId,
            instanceId: $instance->instanceId,
            revision: $nextRev,
            syncMode: 'patch',
            patch: $patch,
            ackEditSeq: $ack,
            serverMutations: $serverMutations,
        );
    }

    /**
     * @param  array<string, mixed>  $form
     * @param  list<array<string, mixed>>  $serverMutations
     */
    private function runReactiveCallbacks(
        ResourceDefinition $resource,
        FieldDefinition $triggerField,
        mixed $value,
        array &$form,
        array &$serverMutations,
        int $revision,
    ): void {
        $queue = [['field' => $triggerField, 'value' => $value, 'depth' => 0]];
        $visitedCount = [];

        while ($queue !== []) {
            $item = array_shift($queue);
            $f = $item['field'];
            $depth = $item['depth'];
            if ($depth > self::MAX_CASCADE_DEPTH) {
                throw new ProtocolException(ErrorCode::VALIDATION_FAILED, 'Reactive callback cascade exceeded maximum depth.');
            }
            $visitedCount[$f->name] = ($visitedCount[$f->name] ?? 0) + 1;
            if ($visitedCount[$f->name] > 4) {
                throw new ProtocolException(ErrorCode::VALIDATION_FAILED, "Reactive cycle detected on field '{$f->name}'.");
            }
            if ($f->afterStateUpdated === null) {
                continue;
            }

            $get = new Get($form);
            $set = new Set($form);
            ($f->afterStateUpdated)($item['value'], $get, $set);

            foreach ($set->drainMutations() as $mut) {
                $targetNode = NodeId::field('form', $mut['field']);
                $serverMutations[] = [
                    'path' => $targetNode,
                    'cause' => 'reactive_callback',
                    'revision' => $revision,
                    'originating_intent' => 'field.update',
                ];
                if ($mut['triggerHooks']) {
                    $nextField = $resource->findField($mut['field']);
                    if ($nextField !== null) {
                        $queue[] = ['field' => $nextField, 'value' => $mut['value'], 'depth' => $depth + 1];
                    }
                }
            }
        }
    }

    /**
     * @return list<array{field: string, item_id: ?string}>
     */
    private function parseFormPath(string $targetId): array
    {
        $parts = explode('/', $targetId);
        if ($parts[0] === 'form') {
            array_shift($parts);
        }
        $segments = [];
        foreach ($parts as $part) {
            if ($part === '') {
                continue;
            }
            $hashPos = strpos($part, '#');
            if ($hashPos === false) {
                $segments[] = ['field' => $part, 'item_id' => null];
            } else {
                $segments[] = [
                    'field' => substr($part, 0, $hashPos),
                    'item_id' => substr($part, $hashPos + 1),
                ];
            }
        }

        return $segments;
    }

    /**
     * @param  array<string, mixed>  $form
     * @param  list<array{field: string, item_id: ?string}>  $segments
     * @param  list<array<string, mixed>>  $serverMutations
     */
    private function updateNestedField(
        RequestContext $ctx,
        ResourceDefinition $resource,
        array &$form,
        array $segments,
        mixed $value,
        array &$serverMutations,
        int $nextRev,
    ): void {
        $rootField = $resource->findField($segments[0]['field']);
        if ($rootField === null) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, "Unknown field '{$segments[0]['field']}'.");
        }

        $cursor = &$form;
        $def = $rootField;
        $lastIdx = count($segments) - 1;
        for ($i = 0; $i < $lastIdx; $i++) {
            $seg = $segments[$i];
            $itemId = $seg['item_id'];
            if ($itemId === null || ! isset($cursor[$seg['field']][$itemId]) || ! is_array($cursor[$seg['field']][$itemId])) {
                throw new ProtocolException(ErrorCode::NOT_FOUND, "Nested repeater item missing at segment '{$seg['field']}'.");
            }
            $cursor = &$cursor[$seg['field']][$itemId];
            $nextName = $segments[$i + 1]['field'];
            $nextDef = null;
            foreach ($def->schema as $childDef) {
                if ($childDef->name === $nextName) {
                    $nextDef = $childDef;
                    break;
                }
            }
            if ($nextDef === null) {
                throw new ProtocolException(ErrorCode::NOT_FOUND, "Unknown nested schema field '{$nextName}'.");
            }
            $def = $nextDef;
        }

        $leafName = $segments[$lastIdx]['field'];
        if (! $def->writable || $def->readonly) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, "Field '{$leafName}' is not writable.");
        }
        if ($def->type === 'decimal' && $value !== null && $value !== '') {
            try {
                $value = $this->inputParser->parseDecimal($value, $ctx);
            } catch (ProtocolException) {
            }
        }
        $cursor[$leafName] = $value;

        if ($rootField->ancestorMutate !== null) {
            $before = $form;
            $form = ($rootField->ancestorMutate)($form, $rootField);
            foreach ($form as $k => $v) {
                if (($before[$k] ?? null) !== $v && $k !== $rootField->name) {
                    $serverMutations[] = [
                        'path' => NodeId::field('form', (string) $k),
                        'cause' => 'reactive_callback',
                        'revision' => $nextRev,
                        'originating_intent' => 'field.update',
                    ];
                }
            }
        }
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<string, mixed>
     */
    private function handleRepeaterIntent(
        RequestContext $ctx,
        PanelInstance $instance,
        string $requestId,
        string $operation,
        string $targetId,
        array $payload,
    ): array {
        [$resource, $mode, $recordId] = $this->resolveRoute($instance->routeId, $instance->state['record_id'] ?? null);
        $ability = $mode === 'create' ? 'create' : 'update';
        $record = $recordId !== null ? $this->persistence->findScopedRecord($ctx, $resource->slug, $recordId) : null;
        if (! $this->policy->authorize($ctx, $resource->slug, $ability, $record)) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Forbidden.');
        }

        $segments = $this->parseFormPath($targetId);
        if ($segments === []) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'Invalid repeater target_id.');
        }
        $rootField = $resource->findField($segments[0]['field']);
        if ($rootField === null) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, "Unknown field '{$segments[0]['field']}'.");
        }

        $state = $instance->state;
        $form = is_array($state['form'] ?? null) ? $state['form'] : [];

        // Traverse to parent container array containing the target repeater map
        $parent = &$form;
        $targetDef = $rootField;
        $lastIdx = count($segments) - 1;
        for ($i = 0; $i < $lastIdx; $i++) {
            $seg = $segments[$i];
            $itemId = $seg['item_id'];
            if ($itemId === null || ! isset($parent[$seg['field']][$itemId]) || ! is_array($parent[$seg['field']][$itemId])) {
                throw new ProtocolException(ErrorCode::NOT_FOUND, "Repeater parent item missing: {$seg['field']}#{$itemId}");
            }
            $parent = &$parent[$seg['field']][$itemId];
            $nextName = $segments[$i + 1]['field'];
            $nextDef = null;
            foreach ($targetDef->schema as $childDef) {
                if ($childDef->name === $nextName) {
                    $nextDef = $childDef;
                    break;
                }
            }
            if ($nextDef === null) {
                throw new ProtocolException(ErrorCode::NOT_FOUND, "Unknown nested repeater '{$nextName}'.");
            }
            $targetDef = $nextDef;
        }

        $repName = $segments[$lastIdx]['field'];
        if (! in_array($targetDef->type, ['repeater', 'builder'], true)) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Target '{$repName}' is not a repeater or builder.");
        }
        if ($targetDef->disabledWhenAst !== null && ExprAst::evaluate($targetDef->disabledWhenAst, $form)) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, "Repeater '{$repName}' is disabled.");
        }

        $items = is_array($parent[$repName] ?? null) ? $parent[$repName] : [];
        if (array_is_list($items)) {
            $items = $this->repeaterEngine->hydrate($items);
        }

        $journal = new MutationJournal;
        $serverMutations = [];
        $nextRev = $instance->revision + 1;

        if ($operation === 'repeater.add' || $operation === 'repeater.add_between') {
            if ($targetDef->maxItems !== null && count($items) >= $targetDef->maxItems) {
                throw new ProtocolException(ErrorCode::VALIDATION_FAILED, "Repeater '{$repName}' reached max_items ({$targetDef->maxItems}).");
            }
            $defaults = [];
            foreach ($targetDef->schema as $subField) {
                $defaults[$subField->name] = $subField->default;
            }
            if (is_array($payload['defaults'] ?? null)) {
                $defaults = array_merge($defaults, $payload['defaults']);
            }
            $afterKey = $operation === 'repeater.add_between' ? (string) ($payload['after_key'] ?? '') : null;
            $res = $this->repeaterEngine->add($items, $defaults, $afterKey === '' ? null : $afterKey);
            $parent[$repName] = $res['items'];
            $serverMutations[] = [
                'path' => $targetId . '#' . $res['new_key'],
                'cause' => 'reactive_callback',
                'revision' => $nextRev,
                'originating_intent' => $operation,
            ];
        } elseif ($operation === 'repeater.clone') {
            if ($targetDef->maxItems !== null && count($items) >= $targetDef->maxItems) {
                throw new ProtocolException(ErrorCode::VALIDATION_FAILED, "Repeater '{$repName}' reached max_items ({$targetDef->maxItems}).");
            }
            $sourceKey = (string) ($payload['item_id'] ?? '');
            $res = $this->repeaterEngine->cloneItem($items, $sourceKey);
            $parent[$repName] = $res['items'];
            $serverMutations[] = [
                'path' => $targetId . '#' . $res['new_key'],
                'cause' => 'reactive_callback',
                'revision' => $nextRev,
                'originating_intent' => $operation,
            ];
        } elseif ($operation === 'repeater.delete') {
            $itemKey = (string) ($payload['item_id'] ?? '');
            if (count($items) <= $targetDef->minItems) {
                throw new ProtocolException(ErrorCode::VALIDATION_FAILED, "Repeater '{$repName}' cannot go below min_items ({$targetDef->minItems}).");
            }
            $parent[$repName] = $this->repeaterEngine->delete($items, $itemKey, $journal, $targetId);
            $serverMutations[] = [
                'path' => $targetId . '#' . $itemKey,
                'cause' => 'structural_removal',
                'revision' => $nextRev,
                'originating_intent' => $operation,
            ];
        } elseif ($operation === 'repeater.reorder') {
            $orderedKeys = is_array($payload['ordered_keys'] ?? null) ? array_values($payload['ordered_keys']) : [];
            $parent[$repName] = $this->repeaterEngine->reorder($items, $orderedKeys);
        }

        // Prune callbacks targeting deleted nodes, then recompute ancestor derived fields
        if ($rootField->ancestorMutate !== null) {
            $before = $form;
            $form = ($rootField->ancestorMutate)($form, $journal);
            foreach ($form as $k => $v) {
                $path = NodeId::field('form', (string) $k);
                if (! $journal->isRemoved($path) && ($before[$k] ?? null) !== $v && $k !== $rootField->name) {
                    $serverMutations[] = [
                        'path' => $path,
                        'cause' => 'reactive_callback',
                        'revision' => $nextRev,
                        'originating_intent' => $operation,
                    ];
                }
            }
        }

        $state['form'] = $form;
        $nextSnapshot = $this->buildSnapshot($ctx, $instance->routeId, $recordId, $state);
        $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);

        $nextInstance = new PanelInstance(
            instanceId: $instance->instanceId,
            panelId: $instance->panelId,
            tenantId: $instance->tenantId,
            principalId: $instance->principalId,
            sessionId: $instance->sessionId,
            routeId: $instance->routeId,
            schemaDefinitionVersion: $instance->schemaDefinitionVersion,
            revision: $nextRev,
            state: $state,
            lastSnapshot: $nextSnapshot,
            expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
        );
        if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
            throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
        }

        return $this->responseEnvelope(
            requestId: $requestId,
            instanceId: $instance->instanceId,
            revision: $nextRev,
            syncMode: 'patch',
            patch: $patch,
            serverMutations: $serverMutations,
        );
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<string, mixed>
     */
    private function handleUploadGrant(
        RequestContext $ctx,
        PanelInstance $instance,
        string $requestId,
        string $targetId,
        array $payload,
        mixed $idempotencyKey,
    ): array {
        if ($this->uploadService === null) {
            throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'Storage quarantine service is not configured.');
        }
        [$resource, $mode, $recordId] = $this->resolveRoute($instance->routeId, $instance->state['record_id'] ?? null);
        $ability = $mode === 'create' ? 'create' : 'update';
        $record = $recordId !== null ? $this->persistence->findScopedRecord($ctx, $resource->slug, $recordId) : null;
        if (! $this->policy->authorize($ctx, $resource->slug, $ability, $record)) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Forbidden.');
        }

        $fieldName = NodeId::extractFieldName($targetId);
        $field = $resource->findField($fieldName);
        if ($field === null || ! $field->writable || $field->readonly) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, "Upload target '{$fieldName}' is not writable.");
        }
        $form = is_array($instance->state['form'] ?? null) ? $instance->state['form'] : [];
        if ($field->visibleWhenAst !== null && ! ExprAst::evaluate($field->visibleWhenAst, $form)) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, "Upload target '{$fieldName}' is not visible.");
        }

        $grant = $this->uploadService->initiateGrant(
            ctx: $ctx,
            originalFilename: (string) ($payload['filename'] ?? 'upload.bin'),
            declaredSize: (int) ($payload['declared_size'] ?? 0),
            declaredMime: (string) ($payload['declared_mime'] ?? 'application/octet-stream'),
        );

        $state = $instance->state;
        $state['uploads'][$grant['id']] = $grant;
        $nextRev = $instance->revision + 1;
        $nextInstance = new PanelInstance(
            instanceId: $instance->instanceId,
            panelId: $instance->panelId,
            tenantId: $instance->tenantId,
            principalId: $instance->principalId,
            sessionId: $instance->sessionId,
            routeId: $instance->routeId,
            schemaDefinitionVersion: $instance->schemaDefinitionVersion,
            revision: $nextRev,
            state: $state,
            lastSnapshot: $instance->lastSnapshot,
            expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
        );
        if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
            throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
        }

        return $this->responseEnvelope(
            requestId: $requestId,
            instanceId: $instance->instanceId,
            revision: $nextRev,
            syncMode: 'noop',
            effects: [
                ['effect_id' => 'grant-' . $grant['id'], 'type' => 'event.dispatch', 'payload' => ['event' => 'upload.granted', 'grant' => $grant]],
            ],
        );
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<string, mixed>
     */
    private function handleUploadFinalize(
        RequestContext $ctx,
        PanelInstance $instance,
        string $requestId,
        string $targetId,
        array $payload,
        mixed $idempotencyKey,
    ): array {
        if ($this->uploadService === null) {
            throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'Storage quarantine service is not configured.');
        }
        if (! is_string($idempotencyKey) || strlen($idempotencyKey) < 8) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'upload.finalize requires idempotency_key (>= 8 chars).');
        }
        [$resource, $mode, $recordId] = $this->resolveRoute($instance->routeId, $instance->state['record_id'] ?? null);

        $grantId = (string) ($payload['grant_id'] ?? '');
        $fencingToken = is_int($payload['fencing_token'] ?? null) ? $payload['fencing_token'] : null;
        $attached = $this->uploadService->finalize(
            ctx: $ctx,
            grantId: $grantId,
            idempotencyKey: $idempotencyKey,
            resourceType: $resource->slug,
            resourceId: $recordId ?? 'draft',
            fencingToken: $fencingToken,
        );

        $state = $instance->state;
        $state['uploads'][$grantId] = $attached;
        $nextRev = $instance->revision + 1;
        $nextInstance = new PanelInstance(
            instanceId: $instance->instanceId,
            panelId: $instance->panelId,
            tenantId: $instance->tenantId,
            principalId: $instance->principalId,
            sessionId: $instance->sessionId,
            routeId: $instance->routeId,
            schemaDefinitionVersion: $instance->schemaDefinitionVersion,
            revision: $nextRev,
            state: $state,
            lastSnapshot: $instance->lastSnapshot,
            expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
        );
        if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
            throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
        }

        return $this->responseEnvelope(
            requestId: $requestId,
            instanceId: $instance->instanceId,
            revision: $nextRev,
            syncMode: 'noop',
            effects: [
                ['effect_id' => 'fin-' . $grantId, 'type' => 'event.dispatch', 'payload' => ['event' => 'upload.finalized', 'attachment' => $attached]],
            ],
        );
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<string, mixed>
     */
    private function handleTableQuery(
        RequestContext $ctx,
        PanelInstance $instance,
        string $requestId,
        array $payload,
    ): array {
        [$resource] = $this->resolveRoute($instance->routeId, null);
        if (! $this->policy->authorize($ctx, $resource->slug, 'viewAny')) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Forbidden.');
        }

        $sort = is_string($payload['sort'] ?? null) ? $payload['sort'] : 'id';
        if (! in_array($sort, $resource->sortableColumns, true)) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Invalid sort column: {$sort}");
        }
        $dir = strtolower((string) ($payload['direction'] ?? 'asc'));
        if (! in_array($dir, ['asc', 'desc'], true)) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'Invalid sort direction.');
        }

        $perPage = max(1, min(100, (int) ($payload['per_page'] ?? 15)));
        $page = max(1, (int) ($payload['page'] ?? 1));
        $search = is_string($payload['search'] ?? null) ? $payload['search'] : '';
        $filters = is_array($payload['filters'] ?? null) ? $payload['filters'] : ($instance->state['table']['filters'] ?? []);
        $qb = array_key_exists('query_builder', $payload)
            ? (is_array($payload['query_builder']) ? $payload['query_builder'] : null)
            : ($instance->state['table']['query_builder'] ?? null);
        $groupBy = array_key_exists('group_by', $payload)
            ? (is_string($payload['group_by']) ? $payload['group_by'] : null)
            : ($instance->state['table']['group_by'] ?? null);
        $trashed = is_string($payload['trashed'] ?? null) ? $payload['trashed'] : ($instance->state['table']['trashed'] ?? 'without');
        if (! in_array($trashed, ['without', 'with', 'only'], true)) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Invalid trashed filter: {$trashed}");
        }
        $visibleColumns = is_array($payload['visible_columns'] ?? null)
            ? array_values(array_map('strval', $payload['visible_columns']))
            : ($instance->state['table']['visible_columns'] ?? null);

        $state = $instance->state;
        $state['table'] = [
            'search' => $search,
            'sort' => $sort,
            'direction' => $dir,
            'page' => $page,
            'per_page' => $perPage,
            'filters' => $filters,
            'query_builder' => $qb,
            'group_by' => $groupBy,
            'trashed' => $trashed,
            'visible_columns' => $visibleColumns,
            'parent_id' => $payload['parent_id'] ?? ($state['table']['parent_id'] ?? null),
        ];

        $nextRev = $instance->revision + 1;
        $nextSnapshot = $this->buildSnapshot($ctx, $instance->routeId, null, $state);
        $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);

        $nextInstance = new PanelInstance(
            instanceId: $instance->instanceId,
            panelId: $instance->panelId,
            tenantId: $instance->tenantId,
            principalId: $instance->principalId,
            sessionId: $instance->sessionId,
            routeId: $instance->routeId,
            schemaDefinitionVersion: $instance->schemaDefinitionVersion,
            revision: $nextRev,
            state: $state,
            lastSnapshot: $nextSnapshot,
            expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
        );
        if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
            throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
        }

        return $this->responseEnvelope(
            requestId: $requestId,
            instanceId: $instance->instanceId,
            revision: $nextRev,
            syncMode: 'patch',
            patch: $patch,
        );
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<string, mixed>
     */
    private function handleTableReorder(
        RequestContext $ctx,
        PanelInstance $instance,
        string $requestId,
        array $payload,
    ): array {
        if (! $this->persistence instanceof RelationalPersistencePort || ! $this->persistence->capabilities()->supports('persistence.operations.bulk_reorder')) {
            throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'Persistence adapter does not support bulk_reorder.');
        }
        [$resource] = $this->resolveRoute($instance->routeId, null);
        if (! $this->policy->authorize($ctx, $resource->slug, 'update')) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Reorder permission denied.');
        }
        $orderedIds = is_array($payload['ordered_ids'] ?? null) ? array_values(array_map('strval', $payload['ordered_ids'])) : [];
        if ($orderedIds === []) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'ordered_ids cannot be empty.');
        }
        $sortCol = is_string($payload['sort_column'] ?? null) ? $payload['sort_column'] : 'sort_order';

        $persistence = $this->persistence;
        $this->persistence->transaction(function () use ($ctx, $resource, $orderedIds, $sortCol, $persistence): void {
            $persistence->reorderRecords($ctx, $resource->slug, $orderedIds, $sortCol);
        });

        $nextRev = $instance->revision + 1;
        $nextSnapshot = $this->buildSnapshot($ctx, $instance->routeId, null, $instance->state);
        $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);
        $nextInstance = new PanelInstance(
            instanceId: $instance->instanceId,
            panelId: $instance->panelId,
            tenantId: $instance->tenantId,
            principalId: $instance->principalId,
            sessionId: $instance->sessionId,
            routeId: $instance->routeId,
            schemaDefinitionVersion: $instance->schemaDefinitionVersion,
            revision: $nextRev,
            state: $instance->state,
            lastSnapshot: $nextSnapshot,
            expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
        );
        if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
            throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
        }

        return $this->responseEnvelope(
            requestId: $requestId,
            instanceId: $instance->instanceId,
            revision: $nextRev,
            syncMode: 'patch',
            patch: $patch,
            effects: [
                ['effect_id' => 'eff-reorder-' . $nextRev, 'type' => 'toast', 'payload' => ['title' => "{$resource->pluralLabel} reordered", 'status' => 'success']],
            ],
        );
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<string, mixed>
     */
    private function handleSearchQuery(
        RequestContext $ctx,
        PanelInstance $instance,
        string $requestId,
        array $payload,
    ): array {
        $query = is_string($payload['query'] ?? null) ? $payload['query'] : '';
        $limit = max(1, min(20, (int) ($payload['limit_per_resource'] ?? 5)));
        $results = $this->globalSearch->search($ctx, $this->panel, $this->persistence, $this->policy, $query, $limit);
        if ($this->extensions !== null) {
            $results = $this->extensions->dispatchHook('search.results', $results);
        }

        $state = $instance->state;
        $state['global_search'] = ['query' => $query, 'results' => $results];
        $nextRev = $instance->revision + 1;
        $nextSnapshot = $this->buildSnapshot($ctx, $instance->routeId, is_string($state['record_id'] ?? null) ? $state['record_id'] : null, $state);
        $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);
        $nextInstance = new PanelInstance(
            instanceId: $instance->instanceId,
            panelId: $instance->panelId,
            tenantId: $instance->tenantId,
            principalId: $instance->principalId,
            sessionId: $instance->sessionId,
            routeId: $instance->routeId,
            schemaDefinitionVersion: $instance->schemaDefinitionVersion,
            revision: $nextRev,
            state: $state,
            lastSnapshot: $nextSnapshot,
            expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
        );
        if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
            throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
        }

        return $this->responseEnvelope(
            requestId: $requestId,
            instanceId: $instance->instanceId,
            revision: $nextRev,
            syncMode: 'patch',
            patch: $patch,
            effects: [[
                'effect_id' => 'eff-search-' . $nextRev,
                'type' => 'event.dispatch',
                'payload' => ['event' => 'search.results', 'results' => $results],
            ]],
        );
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<string, mixed>
     */
    private function handleActionCall(
        RequestContext $ctx,
        PanelInstance $instance,
        string $requestId,
        string $targetId,
        array $payload,
        mixed $idempotencyKey,
    ): array {
        if (! is_string($idempotencyKey) || strlen($idempotencyKey) < 8) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'Mutating action.call requires idempotency_key (>= 8 chars).');
        }

        $scopeKey = implode(':', [$this->panel->id, $ctx->tenantId() ?? 'global', $ctx->actorId(), $targetId]);
        $payloadHash = PayloadGuard::canonicalHash(['target_id' => $targetId, 'payload' => $payload]);

        if ($targetId === 'panel/tenant-menu/switch') {
            return $this->persistence->transaction(function () use (
                $ctx,
                $instance,
                $requestId,
                $payload,
                $scopeKey,
                $idempotencyKey,
                $payloadHash,
            ): array {
                $lookup = $this->idempotency->acquireOrReplay($scopeKey, $idempotencyKey, $payloadHash);
                if ($lookup->status === 'payload_mismatch') {
                    throw new ProtocolException(ErrorCode::IDEMPOTENCY_PAYLOAD_MISMATCH, 'Idempotency key reused with different payload.');
                }
                if ($lookup->status === 'committed' && $lookup->outcome !== null) {
                    $replayed = $lookup->outcome;
                    $replayed['request_id'] = $requestId;

                    return $replayed;
                }

                $targetSlug = is_string($payload['target_tenant_slug'] ?? null) ? $payload['target_tenant_slug'] : '';
                $targetIdVal = is_string($payload['target_tenant_id'] ?? null) ? $payload['target_tenant_id'] : '';
                $targetTenant = null;
                if ($this->persistence instanceof TenantDirectoryPort) {
                    $targetTenant = $targetSlug !== ''
                        ? $this->persistence->findTenantBySlug($targetSlug)
                        : ($targetIdVal !== '' ? $this->persistence->findTenantById($targetIdVal) : null);
                }
                if ($targetTenant === null) {
                    throw new ProtocolException(ErrorCode::NOT_FOUND, 'Target tenant not found.');
                }
                if (! $this->policy->canAccessTenant($ctx, $targetTenant->id)) {
                    throw new ProtocolException(ErrorCode::FORBIDDEN, 'Access to target tenant denied.');
                }

                $state = $instance->state;
                $state['invalidated_tenant_switch'] = true;
                $nextRev = $instance->revision + 1;
                $nextInstance = new PanelInstance(
                    instanceId: $instance->instanceId,
                    panelId: $instance->panelId,
                    tenantId: $instance->tenantId,
                    principalId: $instance->principalId,
                    sessionId: $instance->sessionId,
                    routeId: $instance->routeId,
                    schemaDefinitionVersion: $instance->schemaDefinitionVersion,
                    revision: $nextRev,
                    state: $state,
                    lastSnapshot: $instance->lastSnapshot,
                    expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
                );
                if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
                    throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
                }

                $redirectUrl = rtrim($this->panel->routePrefix, '/') . '/team/' . $targetTenant->slug;
                $out = $this->responseEnvelope(
                    requestId: $requestId,
                    instanceId: $instance->instanceId,
                    revision: $nextRev,
                    syncMode: 'noop',
                    effects: [
                        ['effect_id' => 'eff-' . substr($payloadHash, 0, 12), 'type' => 'redirect', 'payload' => ['url' => $redirectUrl, 'tenant_id' => $targetTenant->id, 'tenant_slug' => $targetTenant->slug]],
                    ],
                );
                $this->idempotency->commitOutcome($scopeKey, $idempotencyKey, $nextRev, $out);

                return $out;
            });
        }

        [$resource, $mode, $recordId] = $this->resolveRoute($instance->routeId, $instance->state['record_id'] ?? null);

        $txResult = $this->persistence->transaction(function () use (
            $ctx,
            $instance,
            $requestId,
            $targetId,
            $payload,
            $scopeKey,
            $idempotencyKey,
            $payloadHash,
            $resource,
            $mode,
            $recordId,
        ): array {
            $lookup = $this->idempotency->acquireOrReplay($scopeKey, $idempotencyKey, $payloadHash);
            if ($lookup->status === 'payload_mismatch') {
                throw new ProtocolException(ErrorCode::IDEMPOTENCY_PAYLOAD_MISMATCH, 'Idempotency key reused with different payload.');
            }
            if ($lookup->status === 'committed' && $lookup->outcome !== null) {
                return ['__replayed' => true, 'outcome' => $lookup->outcome, 'next_instance' => null];
            }

            if ($targetId === 'page/actions/create') {
                if (! $this->policy->authorize($ctx, $resource->slug, 'create')) {
                    throw new ProtocolException(ErrorCode::FORBIDDEN, 'Create permission denied.');
                }
                $rawData = is_array($payload['data'] ?? null) ? $payload['data'] : [];
                $filtered = $this->policy->filterWritable($ctx, $resource->slug, $rawData, $resource->writableFieldNames());
                [$filtered, $parseErrors] = $this->normalizeLocalizedInputs($ctx, $resource, $filtered);
                [$filtered, $valErrors] = $this->validateResourceInput($ctx, $resource, $filtered);
                $errors = array_merge_recursive($parseErrors, $valErrors);
                if ($errors !== []) {
                    $out = $this->responseEnvelope(
                        requestId: $requestId,
                        instanceId: $instance->instanceId,
                        revision: $instance->revision,
                        syncMode: 'noop',
                        validationErrors: $errors,
                    );
                    $this->idempotency->commitOutcome($scopeKey, $idempotencyKey, $instance->revision, $out);

                    return ['__replayed' => false, 'outcome' => $out, 'next_instance' => null];
                }
                $filtered = $this->preparePersistPayload($resource, $filtered);
                if ($resource->mutateBeforePersist !== null) {
                    $filtered = ($resource->mutateBeforePersist)($filtered, $ctx, 'create');
                }
                $created = $this->persistence->createRecord($ctx, $resource->slug, $filtered);
                $effectId = 'eff-' . substr($payloadHash, 0, 12);
                $this->outbox?->enqueue($ctx, $effectId, "{$resource->slug}.created", ['record_id' => $created['id']]);

                $nextRev = $instance->revision + 1;
                $state = $instance->state;
                $state['record_id'] = $created['id'];
                $state['form'] = $created;
                $nextSnapshot = $this->buildSnapshot($ctx, "{$resource->slug}.edit", (string) $created['id'], $state);
                $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);
                $nextInstance = new PanelInstance(
                    instanceId: $instance->instanceId,
                    panelId: $instance->panelId,
                    tenantId: $instance->tenantId,
                    principalId: $instance->principalId,
                    sessionId: $instance->sessionId,
                    routeId: "{$resource->slug}.edit",
                    schemaDefinitionVersion: $instance->schemaDefinitionVersion,
                    revision: $nextRev,
                    state: $state,
                    lastSnapshot: $nextSnapshot,
                    expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
                );
                $out = $this->responseEnvelope(
                    requestId: $requestId,
                    instanceId: $instance->instanceId,
                    revision: $nextRev,
                    syncMode: 'patch',
                    patch: $patch,
                    effects: [
                        ['effect_id' => $effectId, 'type' => 'toast', 'payload' => ['title' => "{$resource->label} created", 'status' => 'success']],
                        ['effect_id' => 'red-' . substr($payloadHash, 0, 12), 'type' => 'redirect', 'payload' => ['route_id' => "{$resource->slug}.edit", 'record_id' => $created['id']]],
                    ],
                );
                $this->idempotency->commitOutcome($scopeKey, $idempotencyKey, (int) ($created['version'] ?? 1), $out);

                return ['__replayed' => false, 'outcome' => $out, 'next_instance' => $nextInstance];
            }

            if ($targetId === 'page/actions/save') {
                if ($recordId === null) {
                    throw new ProtocolException(ErrorCode::NOT_FOUND, 'No record bound to instance.');
                }
                $existing = $this->persistence->findScopedRecord($ctx, $resource->slug, $recordId);
                if ($existing === null) {
                    throw new ProtocolException(ErrorCode::NOT_FOUND, 'Record not found.');
                }
                if (! $this->policy->authorize($ctx, $resource->slug, 'update', $existing)) {
                    throw new ProtocolException(ErrorCode::FORBIDDEN, 'Update permission denied.');
                }
                $rawData = is_array($payload['data'] ?? null) ? $payload['data'] : [];
                $filtered = $this->policy->filterWritable($ctx, $resource->slug, $rawData, $resource->writableFieldNames());
                [$filtered, $parseErrors] = $this->normalizeLocalizedInputs($ctx, $resource, $filtered);
                $merged = array_merge($existing, $filtered);
                [$merged, $valErrors] = $this->validateResourceInput($ctx, $resource, $merged);
                $errors = array_merge_recursive($parseErrors, $valErrors);
                if ($errors !== []) {
                    $out = $this->responseEnvelope(
                        requestId: $requestId,
                        instanceId: $instance->instanceId,
                        revision: $instance->revision,
                        syncMode: 'noop',
                        validationErrors: $errors,
                    );
                    $this->idempotency->commitOutcome($scopeKey, $idempotencyKey, (int) ($existing['version'] ?? 1), $out);

                    return ['__replayed' => false, 'outcome' => $out, 'next_instance' => null];
                }
                foreach ($resource->fields as $f) {
                    if ($f->type === 'richtext' && array_key_exists($f->name, $filtered) && isset($merged[$f->name])) {
                        $filtered[$f->name] = $merged[$f->name];
                    }
                }
                $filtered = $this->preparePersistPayload($resource, $filtered);
                if ($resource->mutateBeforePersist !== null) {
                    $filtered = ($resource->mutateBeforePersist)($filtered, $ctx, 'edit');
                }
                $expectedVersion = (int) ($existing['version'] ?? 1);
                $updated = $this->persistence->updateRecordOptimistic($ctx, $resource->slug, $recordId, $expectedVersion, $filtered);
                if ($updated === null) {
                    throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Database record version conflict.');
                }
                $effectId = 'eff-' . substr($payloadHash, 0, 12);
                $this->outbox?->enqueue($ctx, $effectId, "{$resource->slug}.updated", ['record_id' => $recordId, 'version' => $updated['version'] ?? $expectedVersion + 1]);

                $nextRev = $instance->revision + 1;
                $state = $instance->state;
                $state['form'] = $updated;
                $nextSnapshot = $this->buildSnapshot($ctx, $instance->routeId, $recordId, $state);
                $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);
                $nextInstance = new PanelInstance(
                    instanceId: $instance->instanceId,
                    panelId: $instance->panelId,
                    tenantId: $instance->tenantId,
                    principalId: $instance->principalId,
                    sessionId: $instance->sessionId,
                    routeId: $instance->routeId,
                    schemaDefinitionVersion: $instance->schemaDefinitionVersion,
                    revision: $nextRev,
                    state: $state,
                    lastSnapshot: $nextSnapshot,
                    expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
                );
                $out = $this->responseEnvelope(
                    requestId: $requestId,
                    instanceId: $instance->instanceId,
                    revision: $nextRev,
                    syncMode: 'patch',
                    patch: $patch,
                    effects: [
                        ['effect_id' => $effectId, 'type' => 'toast', 'payload' => ['title' => "{$resource->label} saved", 'status' => 'success']],
                    ],
                );
                $this->idempotency->commitOutcome($scopeKey, $idempotencyKey, (int) ($updated['version'] ?? 1), $out);

                return ['__replayed' => false, 'outcome' => $out, 'next_instance' => $nextInstance];
            }

            if ($targetId === 'page/actions/delete' || str_starts_with($targetId, 'table/rows/delete#')) {
                $targetRecordId = str_starts_with($targetId, 'table/rows/delete#')
                    ? substr($targetId, strlen('table/rows/delete#'))
                    : ($recordId ?? (string) ($payload['record_id'] ?? ''));
                $existing = $this->persistence->findScopedRecord($ctx, $resource->slug, $targetRecordId);
                if ($existing === null) {
                    throw new ProtocolException(ErrorCode::NOT_FOUND, 'Record not found.');
                }
                if (! $this->policy->authorize($ctx, $resource->slug, 'delete', $existing)) {
                    throw new ProtocolException(ErrorCode::FORBIDDEN, 'Delete permission denied.');
                }
                if ($resource->softDeletes && $this->persistence instanceof SoftDeletePersistencePort) {
                    $this->persistence->softDeleteRecord($ctx, $resource->slug, $targetRecordId);
                } else {
                    $this->persistence->deleteRecord($ctx, $resource->slug, $targetRecordId);
                }
                $effectId = 'eff-' . substr($payloadHash, 0, 12);
                $this->outbox?->enqueue($ctx, $effectId, "{$resource->slug}.deleted", ['record_id' => $targetRecordId]);

                $nextRev = $instance->revision + 1;
                $state = $instance->state;
                $nextRoute = $mode === 'list' ? $instance->routeId : "{$resource->slug}.list";
                $nextSnapshot = $this->buildSnapshot($ctx, $nextRoute, null, $state);
                $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);
                $nextInstance = new PanelInstance(
                    instanceId: $instance->instanceId,
                    panelId: $instance->panelId,
                    tenantId: $instance->tenantId,
                    principalId: $instance->principalId,
                    sessionId: $instance->sessionId,
                    routeId: $nextRoute,
                    schemaDefinitionVersion: $instance->schemaDefinitionVersion,
                    revision: $nextRev,
                    state: $state,
                    lastSnapshot: $nextSnapshot,
                    expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
                );
                $out = $this->responseEnvelope(
                    requestId: $requestId,
                    instanceId: $instance->instanceId,
                    revision: $nextRev,
                    syncMode: 'patch',
                    patch: $patch,
                    effects: [
                        ['effect_id' => $effectId, 'type' => 'toast', 'payload' => ['title' => "{$resource->label} deleted", 'status' => 'success']],
                    ],
                );
                $this->idempotency->commitOutcome($scopeKey, $idempotencyKey, 1, $out);

                return ['__replayed' => false, 'outcome' => $out, 'next_instance' => $nextInstance];
            }

            if ($targetId === 'page/actions/restore' || str_starts_with($targetId, 'table/rows/restore#')) {
                if (! $this->persistence instanceof SoftDeletePersistencePort) {
                    throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'Soft deletes not supported.');
                }
                $targetRecordId = str_starts_with($targetId, 'table/rows/restore#')
                    ? substr($targetId, strlen('table/rows/restore#'))
                    : ($recordId ?? (string) ($payload['record_id'] ?? ''));
                $existing = $this->persistence->findScopedRecordIncludingTrashed($ctx, $resource->slug, $targetRecordId);
                if ($existing === null) {
                    throw new ProtocolException(ErrorCode::NOT_FOUND, 'Record not found.');
                }
                if (! $this->policy->authorize($ctx, $resource->slug, 'restore', $existing)) {
                    throw new ProtocolException(ErrorCode::FORBIDDEN, 'Restore permission denied.');
                }
                $this->persistence->restoreRecord($ctx, $resource->slug, $targetRecordId);
                $nextRev = $instance->revision + 1;
                $nextSnapshot = $this->buildSnapshot($ctx, $instance->routeId, $recordId, $instance->state);
                $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);
                $nextInstance = new PanelInstance(
                    instanceId: $instance->instanceId,
                    panelId: $instance->panelId,
                    tenantId: $instance->tenantId,
                    principalId: $instance->principalId,
                    sessionId: $instance->sessionId,
                    routeId: $instance->routeId,
                    schemaDefinitionVersion: $instance->schemaDefinitionVersion,
                    revision: $nextRev,
                    state: $instance->state,
                    lastSnapshot: $nextSnapshot,
                    expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
                );
                if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
                    throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
                }
                $out = $this->responseEnvelope(
                    requestId: $requestId,
                    instanceId: $instance->instanceId,
                    revision: $nextRev,
                    syncMode: 'patch',
                    patch: $patch,
                    effects: [['effect_id' => 'eff-' . substr($payloadHash, 0, 12), 'type' => 'toast', 'payload' => ['title' => "{$resource->label} restored", 'status' => 'success']]],
                );
                $this->idempotency->commitOutcome($scopeKey, $idempotencyKey, 1, $out);

                return $out;
            }

            if ($targetId === 'page/actions/force_delete' || str_starts_with($targetId, 'table/rows/force_delete#')) {
                if (! $this->persistence instanceof SoftDeletePersistencePort) {
                    throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'Soft deletes not supported.');
                }
                $targetRecordId = str_starts_with($targetId, 'table/rows/force_delete#')
                    ? substr($targetId, strlen('table/rows/force_delete#'))
                    : ($recordId ?? (string) ($payload['record_id'] ?? ''));
                $existing = $this->persistence->findScopedRecordIncludingTrashed($ctx, $resource->slug, $targetRecordId);
                if ($existing === null) {
                    throw new ProtocolException(ErrorCode::NOT_FOUND, 'Record not found.');
                }
                if (! $this->policy->authorize($ctx, $resource->slug, 'forceDelete', $existing)) {
                    throw new ProtocolException(ErrorCode::FORBIDDEN, 'Force delete permission denied.');
                }
                $this->persistence->forceDeleteRecord($ctx, $resource->slug, $targetRecordId);
                $nextRev = $instance->revision + 1;
                $nextRoute = $mode === 'list' ? $instance->routeId : "{$resource->slug}.list";
                $nextSnapshot = $this->buildSnapshot($ctx, $nextRoute, null, $instance->state);
                $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);
                $nextInstance = new PanelInstance(
                    instanceId: $instance->instanceId,
                    panelId: $instance->panelId,
                    tenantId: $instance->tenantId,
                    principalId: $instance->principalId,
                    sessionId: $instance->sessionId,
                    routeId: $nextRoute,
                    schemaDefinitionVersion: $instance->schemaDefinitionVersion,
                    revision: $nextRev,
                    state: $instance->state,
                    lastSnapshot: $nextSnapshot,
                    expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
                );
                if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
                    throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
                }
                $out = $this->responseEnvelope(
                    requestId: $requestId,
                    instanceId: $instance->instanceId,
                    revision: $nextRev,
                    syncMode: 'patch',
                    patch: $patch,
                    effects: [['effect_id' => 'eff-' . substr($payloadHash, 0, 12), 'type' => 'toast', 'payload' => ['title' => "{$resource->label} permanently deleted", 'status' => 'success']]],
                );
                $this->idempotency->commitOutcome($scopeKey, $idempotencyKey, 1, $out);

                return $out;
            }

            if ($targetId === 'page/actions/replicate' || str_starts_with($targetId, 'table/rows/replicate#')) {
                if (! $this->persistence instanceof SoftDeletePersistencePort) {
                    throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'Replicate not supported.');
                }
                $targetRecordId = str_starts_with($targetId, 'table/rows/replicate#')
                    ? substr($targetId, strlen('table/rows/replicate#'))
                    : ($recordId ?? (string) ($payload['record_id'] ?? ''));
                $existing = $this->persistence->findScopedRecord($ctx, $resource->slug, $targetRecordId);
                if ($existing === null) {
                    throw new ProtocolException(ErrorCode::NOT_FOUND, 'Record not found.');
                }
                if (! $this->policy->authorize($ctx, $resource->slug, 'replicate', $existing)) {
                    throw new ProtocolException(ErrorCode::FORBIDDEN, 'Replicate permission denied.');
                }
                $overrides = is_array($payload['overrides'] ?? null) ? $this->policy->filterWritable($ctx, $resource->slug, $payload['overrides'], $resource->writableFieldNames()) : [];
                $replicated = $this->persistence->replicateRecord($ctx, $resource->slug, $targetRecordId, $overrides);
                if ($replicated === null) {
                    throw new ProtocolException(ErrorCode::NOT_FOUND, 'Replication failed.');
                }
                $nextRev = $instance->revision + 1;
                $nextSnapshot = $this->buildSnapshot($ctx, $instance->routeId, $recordId, $instance->state);
                $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);
                $nextInstance = new PanelInstance(
                    instanceId: $instance->instanceId,
                    panelId: $instance->panelId,
                    tenantId: $instance->tenantId,
                    principalId: $instance->principalId,
                    sessionId: $instance->sessionId,
                    routeId: $instance->routeId,
                    schemaDefinitionVersion: $instance->schemaDefinitionVersion,
                    revision: $nextRev,
                    state: $instance->state,
                    lastSnapshot: $nextSnapshot,
                    expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
                );
                if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
                    throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
                }
                $out = $this->responseEnvelope(
                    requestId: $requestId,
                    instanceId: $instance->instanceId,
                    revision: $nextRev,
                    syncMode: 'patch',
                    patch: $patch,
                    effects: [
                        ['effect_id' => 'eff-' . substr($payloadHash, 0, 12), 'type' => 'toast', 'payload' => ['title' => "{$resource->label} replicated", 'status' => 'success', 'record_id' => $replicated['id']]],
                    ],
                );
                $this->idempotency->commitOutcome($scopeKey, $idempotencyKey, 1, $out);

                return $out;
            }

            if (preg_match('#^relations/([^/]+)/actions/(attach|detach|associate|dissociate)$#', $targetId, $relMatch) === 1) {
                if (! $this->persistence instanceof RelationalPersistencePort) {
                    throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'Relational operations unsupported.');
                }
                $relName = $relMatch[1];
                $relOp = $relMatch[2];
                $relCfg = null;
                foreach ($resource->relationManagers as $rm) {
                    if (($rm['name'] ?? '') === $relName) {
                        $relCfg = $rm;
                        break;
                    }
                }
                if ($relCfg === null) {
                    throw new ProtocolException(ErrorCode::NOT_FOUND, "Unknown relation manager: {$relName}");
                }
                if ($recordId === null) {
                    throw new ProtocolException(ErrorCode::NOT_FOUND, 'Relation manager requires bound parent record.');
                }
                $parentRec = $this->persistence->findScopedRecord($ctx, $resource->slug, $recordId);
                if ($parentRec === null) {
                    throw new ProtocolException(ErrorCode::NOT_FOUND, 'Parent record not found.');
                }
                if (! $this->policy->authorize($ctx, $resource->slug, 'update', $parentRec)) {
                    throw new ProtocolException(ErrorCode::FORBIDDEN, 'Relation update denied.');
                }
                $relRecId = (string) ($payload['record_id'] ?? '');
                $relResource = (string) ($relCfg['related_resource'] ?? $relName);
                if ($relOp === 'attach') {
                    if (! $this->persistence->existsScoped($ctx, $relResource, $relRecId)) {
                        throw new ProtocolException(ErrorCode::VALIDATION_FAILED, 'Target related record unauthorized or missing in tenant.');
                    }
                    $pivotData = is_array($payload['pivot'] ?? null) ? $payload['pivot'] : [];
                    $this->persistence->attachPivot(
                        $ctx,
                        (string) $relCfg['pivot_table'],
                        (string) $relCfg['parent_column'],
                        $recordId,
                        (string) $relCfg['related_column'],
                        $relRecId,
                        $pivotData,
                    );
                    $toastMsg = 'Attached';
                } elseif ($relOp === 'detach') {
                    $this->persistence->detachPivot(
                        $ctx,
                        (string) $relCfg['pivot_table'],
                        (string) $relCfg['parent_column'],
                        $recordId,
                        (string) $relCfg['related_column'],
                        $relRecId,
                    );
                    $toastMsg = 'Detached';
                } elseif ($relOp === 'associate') {
                    if (! $this->persistence->existsScoped($ctx, $relResource, $relRecId)) {
                        throw new ProtocolException(ErrorCode::VALIDATION_FAILED, 'Target related record unauthorized.');
                    }
                    $this->persistence->associateRecord($ctx, $relResource, $relRecId, (string) $relCfg['foreign_key'], $recordId);
                    $toastMsg = 'Associated';
                } else {
                    $this->persistence->associateRecord($ctx, $relResource, $relRecId, (string) $relCfg['foreign_key'], null);
                    $toastMsg = 'Dissociated';
                }

                $nextRev = $instance->revision + 1;
                $nextSnapshot = $this->buildSnapshot($ctx, $instance->routeId, $recordId, $instance->state);
                $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);
                $nextInstance = new PanelInstance(
                    instanceId: $instance->instanceId,
                    panelId: $instance->panelId,
                    tenantId: $instance->tenantId,
                    principalId: $instance->principalId,
                    sessionId: $instance->sessionId,
                    routeId: $instance->routeId,
                    schemaDefinitionVersion: $instance->schemaDefinitionVersion,
                    revision: $nextRev,
                    state: $instance->state,
                    lastSnapshot: $nextSnapshot,
                    expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
                );
                if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
                    throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
                }
                $out = $this->responseEnvelope(
                    requestId: $requestId,
                    instanceId: $instance->instanceId,
                    revision: $nextRev,
                    syncMode: 'patch',
                    patch: $patch,
                    effects: [['effect_id' => 'eff-' . substr($payloadHash, 0, 12), 'type' => 'toast', 'payload' => ['title' => $toastMsg, 'status' => 'success']]],
                );
                $this->idempotency->commitOutcome($scopeKey, $idempotencyKey, 1, $out);

                return $out;
            }

            // Bulk actions: <resource>/table/bulk/<action> (SCN-11)
            if (preg_match('#^([^/]+)/table/bulk/([^/]+)$#', $targetId, $bulkMatch) === 1 && $bulkMatch[1] === $resource->slug) {
                $bulkName = $bulkMatch[2];
                $bulkDef = $resource->findBulkAction($bulkName);
                if ($bulkDef === null) {
                    throw new ProtocolException(ErrorCode::NOT_FOUND, "Unknown bulk action: {$bulkName}");
                }
                $rawIds = is_array($payload['selected_ids'] ?? null) ? array_values(array_map('strval', $payload['selected_ids'])) : [];
                $data = is_array($payload['data'] ?? null) ? $payload['data'] : [];
                $succeededIds = [];
                $deniedIds = [];
                $failedIds = [];

                foreach ($rawIds as $selId) {
                    $rec = $this->persistence->findScopedRecord($ctx, $resource->slug, $selId);
                    if ($rec === null) {
                        $deniedIds[] = $selId;
                        continue;
                    }
                    $allowed = $this->policy->authorize($ctx, $resource->slug, $bulkDef->ability, $rec);
                    if ($allowed && $bulkDef->authorizeFn !== null) {
                        $allowed = ($bulkDef->authorizeFn)($ctx, $rec);
                    }
                    if (! $allowed) {
                        $deniedIds[] = $selId;
                        continue;
                    }
                    try {
                        if ($bulkDef->handler !== null) {
                            ($bulkDef->handler)($data, ['ctx' => $ctx, 'record' => $rec, 'persistence' => $this->persistence]);
                        }
                        $succeededIds[] = $selId;
                    } catch (Throwable) {
                        $failedIds[] = $selId;
                    }
                }

                $state = $instance->state;
                if ($bulkDef->deselectRecordsAfterCompletion) {
                    $currentSel = is_array($state['table']['selected_ids'] ?? null) ? $state['table']['selected_ids'] : $rawIds;
                    $state['table']['selected_ids'] = array_values(array_diff(array_map('strval', $currentSel), $succeededIds));
                }

                $totalSelected = count($rawIds);
                $succeededCount = count($succeededIds);
                $summaryTitle = ($bulkDef->successTitle ?? $bulkDef->label) . " {$succeededCount} of {$totalSelected} selected records";

                $nextRev = $instance->revision + 1;
                $nextSnapshot = $this->buildSnapshot($ctx, $instance->routeId, $recordId, $state);
                $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);
                $nextInstance = new PanelInstance(
                    instanceId: $instance->instanceId,
                    panelId: $instance->panelId,
                    tenantId: $instance->tenantId,
                    principalId: $instance->principalId,
                    sessionId: $instance->sessionId,
                    routeId: $instance->routeId,
                    schemaDefinitionVersion: $instance->schemaDefinitionVersion,
                    revision: $nextRev,
                    state: $state,
                    lastSnapshot: $nextSnapshot,
                    expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
                );
                if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
                    throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
                }
                $out = $this->responseEnvelope(
                    requestId: $requestId,
                    instanceId: $instance->instanceId,
                    revision: $nextRev,
                    syncMode: 'patch',
                    patch: $patch,
                    effects: [[
                        'effect_id' => 'eff-' . substr($payloadHash, 0, 12),
                        'type' => 'toast',
                        'payload' => [
                            'title' => $summaryTitle,
                            'status' => ($deniedIds !== [] || $failedIds !== []) ? 'warning' : 'success',
                            'succeeded_ids' => $succeededIds,
                            'denied_ids' => $deniedIds,
                            'failed_ids' => $failedIds,
                        ],
                    ]],
                );
                $this->idempotency->commitOutcome($scopeKey, $idempotencyKey, 1, $out);

                return $out;
            }

            // Custom modal/row/page actions (PS-ACTIONS-001)
            $customMatch = $this->resolveCustomAction($resource, $targetId, $recordId);
            if ($customMatch !== null) {
                [$actionDef, $actionRecId] = $customMatch;
                $existingRec = $actionRecId !== null ? $this->persistence->findScopedRecord($ctx, $resource->slug, $actionRecId) : null;
                if ($actionRecId !== null && $existingRec === null) {
                    throw new ProtocolException(ErrorCode::NOT_FOUND, 'Record not found.');
                }
                $allowed = $this->policy->authorize($ctx, $resource->slug, $actionDef->ability, $existingRec);
                if ($allowed && $actionDef->authorizeFn !== null) {
                    $allowed = ($actionDef->authorizeFn)($ctx, $existingRec);
                }
                if (! $allowed) {
                    throw new ProtocolException(ErrorCode::FORBIDDEN, "Action '{$actionDef->name}' unauthorized.");
                }

                $submitted = is_array($payload['data'] ?? null) ? $payload['data'] : [];
                $fieldsToValidate = $actionDef->formSchema;
                foreach ($actionDef->steps as $stepDef) {
                    foreach ($stepDef['fields'] as $sf) {
                        $fieldsToValidate[] = $sf;
                    }
                }
                $valErrors = $this->validateFieldsList($ctx, $fieldsToValidate, $submitted);
                if ($valErrors !== []) {
                    $out = $this->responseEnvelope(
                        requestId: $requestId,
                        instanceId: $instance->instanceId,
                        revision: $instance->revision,
                        syncMode: 'noop',
                        validationErrors: $valErrors,
                    );
                    $this->idempotency->commitOutcome($scopeKey, $idempotencyKey, $instance->revision, $out);

                    return $out;
                }

                $effects = [];
                $state = $instance->state;
                try {
                    $resultPayload = $actionDef->handler !== null
                        ? ($actionDef->handler)($submitted, ['ctx' => $ctx, 'record' => $existingRec, 'persistence' => $this->persistence])
                        : [];

                    $stack = is_array($state['mounted_actions'] ?? null) ? $state['mounted_actions'] : [];
                    if ($stack !== [] && ($stack[count($stack) - 1]['target_id'] ?? '') === $targetId) {
                        $popped = array_pop($stack);
                        $state['mounted_actions'] = $stack;
                        $effects[] = ['effect_id' => 'mclose-' . $popped['modal_id'], 'type' => 'modal.close', 'payload' => ['modal_id' => $popped['modal_id']]];
                    }
                    $effects[] = [
                        'effect_id' => 'eff-' . substr($payloadHash, 0, 12),
                        'type' => 'toast',
                        'payload' => ['title' => $actionDef->successTitle ?? "{$actionDef->label} completed", 'status' => 'success', 'result' => $resultPayload],
                    ];
                } catch (ActionHaltException $halt) {
                    $out = $this->responseEnvelope(
                        requestId: $requestId,
                        instanceId: $instance->instanceId,
                        revision: $instance->revision,
                        syncMode: 'noop',
                        validationErrors: $halt->validationErrors,
                        effects: [['effect_id' => 'halt-' . substr($payloadHash, 0, 12), 'type' => 'toast', 'payload' => ['title' => $halt->getMessage(), 'status' => 'warning']]],
                    );
                    $this->idempotency->commitOutcome($scopeKey, $idempotencyKey, $instance->revision, $out);

                    return $out;
                } catch (ActionCancelException) {
                    $stack = is_array($state['mounted_actions'] ?? null) ? $state['mounted_actions'] : [];
                    if ($stack !== []) {
                        $popped = array_pop($stack);
                        $state['mounted_actions'] = $stack;
                        $effects[] = ['effect_id' => 'mcancel-' . $popped['modal_id'], 'type' => 'modal.close', 'payload' => ['modal_id' => $popped['modal_id']]];
                    }
                }

                $nextRev = $instance->revision + 1;
                $nextSnapshot = $this->buildSnapshot($ctx, $instance->routeId, $recordId, $state);
                $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);
                $nextInstance = new PanelInstance(
                    instanceId: $instance->instanceId,
                    panelId: $instance->panelId,
                    tenantId: $instance->tenantId,
                    principalId: $instance->principalId,
                    sessionId: $instance->sessionId,
                    routeId: $instance->routeId,
                    schemaDefinitionVersion: $instance->schemaDefinitionVersion,
                    revision: $nextRev,
                    state: $state,
                    lastSnapshot: $nextSnapshot,
                    expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
                );
                if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
                    throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
                }
                $out = $this->responseEnvelope(
                    requestId: $requestId,
                    instanceId: $instance->instanceId,
                    revision: $nextRev,
                    syncMode: 'patch',
                    patch: $patch,
                    effects: $effects,
                );
                $this->idempotency->commitOutcome($scopeKey, $idempotencyKey, 1, $out);

                return $out;
            }

            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Unknown action target: {$targetId}");
        });

        // Wrap any other inner action branches returning raw response envelopes cleanly into txResult shape
        if (! array_key_exists('__replayed', $txResult)) {
            return $txResult;
        }

        if ($txResult['__replayed']) {
            /** @var array<string, mixed> $replayed */
            $replayed = $txResult['outcome'];
            $replayed['request_id'] = $requestId;
            $targetRev = (int) ($replayed['revision'] ?? 0);
            if ($targetRev > $instance->revision) {
                $this->reconcileStateAfterCrash($ctx, $instance, $replayed, $targetRev);
            }

            return $replayed;
        }

        if ($txResult['next_instance'] instanceof PanelInstance) {
            if ($this->afterDbCommitHook !== null) {
                ($this->afterDbCommitHook)($txResult['outcome']);
            }
            if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $txResult['next_instance'])) {
                throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
            }
        }

        return $txResult['outcome'];
    }

    /**
     * Reconciles StateStorePort projection when a previous worker crashed after DB commit before state CAS (ADR-0003, FLT-03).
     *
     * @param  array<string, mixed>  $replayed
     */
    private function reconcileStateAfterCrash(
        RequestContext $ctx,
        PanelInstance $instance,
        array $replayed,
        int $targetRev,
    ): void {
        $patchOps = is_array($replayed['patch'] ?? null) ? $replayed['patch'] : [];
        $reconciledSnapshot = $patchOps !== [] ? JsonPatch::apply($instance->lastSnapshot, $patchOps) : $instance->lastSnapshot;
        $nextRoute = (string) ($reconciledSnapshot['route_id'] ?? $instance->routeId);
        $nextState = $instance->state;
        $recId = $reconciledSnapshot['resource']['record_id'] ?? null;
        if (is_string($recId) && $recId !== '') {
            $nextState['record_id'] = $recId;
            [$res] = $this->resolveRoute($nextRoute, $recId);
            $fresh = $this->persistence->findScopedRecord($ctx, $res->slug, $recId);
            if ($fresh !== null) {
                $nextState['form'] = $fresh;
            }
        } elseif ($nextRoute !== $instance->routeId) {
            unset($nextState['record_id']);
        }

        $reconciled = new PanelInstance(
            instanceId: $instance->instanceId,
            panelId: $instance->panelId,
            tenantId: $instance->tenantId,
            principalId: $instance->principalId,
            sessionId: $instance->sessionId,
            routeId: $nextRoute,
            schemaDefinitionVersion: $instance->schemaDefinitionVersion,
            revision: $targetRev,
            state: $nextState,
            lastSnapshot: $reconciledSnapshot,
            expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
        );
        $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $reconciled);
    }

    /**
     * @return array{0: \PanelSuite\Core\Schema\ActionDefinition, 1: ?string}|null
     */
    private function resolveCustomAction(ResourceDefinition $resource, string $targetId, ?string $boundRecordId): ?array
    {
        if (preg_match('~^page/actions/([^/#]+)$~', $targetId, $m) === 1) {
            $def = $resource->findAction($m[1]);

            return $def !== null ? [$def, $boundRecordId] : null;
        }
        if (preg_match('~^(?:[^/]+/)?table/rows/([^/#]+)#(.+)$~', $targetId, $m) === 1) {
            $def = $resource->findAction($m[1]);

            return $def !== null ? [$def, $m[2]] : null;
        }
        if (preg_match('~^modal/actions/([^/#]+)$~', $targetId, $m) === 1) {
            $def = $resource->findAction($m[1]);

            return $def !== null ? [$def, $boundRecordId] : null;
        }

        return null;
    }

    /**
     * @param  list<FieldDefinition>  $fields
     * @param  array<string, mixed>  $data
     * @return array<string, list<string>>
     */
    private function validateFieldsList(RequestContext $ctx, array $fields, array $data): array
    {
        $tempResource = new ResourceDefinition(
            slug: 'action',
            label: 'Action',
            pluralLabel: 'Actions',
            table: 'actions',
            fields: $fields,
            columns: [],
        );
        [, $errors] = $this->validateResourceInput($ctx, $tempResource, $data);

        return $errors;
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<string, mixed>
     */
    private function handleActionMount(
        RequestContext $ctx,
        PanelInstance $instance,
        string $requestId,
        string $targetId,
        array $payload,
    ): array {
        [$resource, $mode, $recordId] = $this->resolveRoute($instance->routeId, $instance->state['record_id'] ?? null);
        $resolved = $this->resolveCustomAction($resource, $targetId, is_string($payload['record_id'] ?? null) ? $payload['record_id'] : $recordId);
        if ($resolved === null) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, "Unknown action for mount: {$targetId}");
        }
        [$actionDef, $actionRecId] = $resolved;
        if (($payload['mounted_from_url'] ?? false) === true && ! $actionDef->allowUrlMount) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, "Action '{$actionDef->name}' may not be mounted from URL.");
        }
        $existingRec = $actionRecId !== null ? $this->persistence->findScopedRecord($ctx, $resource->slug, $actionRecId) : null;
        if ($actionRecId !== null && $existingRec === null) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, 'Record not found.');
        }
        $allowed = $this->policy->authorize($ctx, $resource->slug, $actionDef->ability, $existingRec);
        if ($allowed && $actionDef->authorizeFn !== null) {
            $allowed = ($actionDef->authorizeFn)($ctx, $existingRec);
        }
        if (! $allowed) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, "Action '{$actionDef->name}' mount unauthorized.");
        }

        $initialData = is_array($payload['data'] ?? null) ? $payload['data'] : [];
        if ($actionDef->mountUsing !== null) {
            $initialData = ($actionDef->mountUsing)($initialData, $existingRec, $ctx);
        }

        $modalId = 'mdl-' . bin2hex(random_bytes(6));
        $stack = is_array($instance->state['mounted_actions'] ?? null) ? $instance->state['mounted_actions'] : [];
        $stack[] = [
            'modal_id' => $modalId,
            'target_id' => $targetId,
            'name' => $actionDef->name,
            'label' => $actionDef->label,
            'modal_type' => $actionDef->modalType,
            'requires_confirmation' => $actionDef->requiresConfirmation,
            'record_id' => $actionRecId,
            'step_index' => 0,
            'step_count' => count($actionDef->steps),
            'data' => $initialData,
        ];

        $state = $instance->state;
        $state['mounted_actions'] = $stack;
        $nextRev = $instance->revision + 1;
        $nextSnapshot = $this->buildSnapshot($ctx, $instance->routeId, $recordId, $state);
        $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);
        $nextInstance = new PanelInstance(
            instanceId: $instance->instanceId,
            panelId: $instance->panelId,
            tenantId: $instance->tenantId,
            principalId: $instance->principalId,
            sessionId: $instance->sessionId,
            routeId: $instance->routeId,
            schemaDefinitionVersion: $instance->schemaDefinitionVersion,
            revision: $nextRev,
            state: $state,
            lastSnapshot: $nextSnapshot,
            expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
        );
        if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
            throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
        }

        return $this->responseEnvelope(
            requestId: $requestId,
            instanceId: $instance->instanceId,
            revision: $nextRev,
            syncMode: 'patch',
            patch: $patch,
            effects: [[
                'effect_id' => 'mopen-' . $modalId,
                'type' => 'modal.open',
                'payload' => ['modal_id' => $modalId, 'modal_type' => $actionDef->modalType, 'label' => $actionDef->label],
            ]],
        );
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<string, mixed>
     */
    private function handleActionStep(
        RequestContext $ctx,
        PanelInstance $instance,
        string $requestId,
        string $targetId,
        array $payload,
    ): array {
        $state = $instance->state;
        $stack = is_array($state['mounted_actions'] ?? null) ? $state['mounted_actions'] : [];
        if ($stack === []) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, 'No mounted modal action.');
        }
        $topIdx = count($stack) - 1;
        $top = $stack[$topIdx];

        [$resource, , $recordId] = $this->resolveRoute($instance->routeId, $instance->state['record_id'] ?? null);
        $resolved = $this->resolveCustomAction($resource, (string) $top['target_id'], $top['record_id'] ?? $recordId);
        if ($resolved === null) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, 'Mounted action definition missing.');
        }
        [$actionDef] = $resolved;

        $stepData = is_array($payload['data'] ?? null) ? $payload['data'] : [];
        $mergedData = array_merge(is_array($top['data'] ?? null) ? $top['data'] : [], $stepData);
        $curStepIdx = (int) ($top['step_index'] ?? 0);
        $dir = strtolower((string) ($payload['direction'] ?? 'next'));

        if ($dir === 'next' && isset($actionDef->steps[$curStepIdx])) {
            $errors = $this->validateFieldsList($ctx, $actionDef->steps[$curStepIdx]['fields'], $mergedData);
            if ($errors !== []) {
                return $this->responseEnvelope(
                    requestId: $requestId,
                    instanceId: $instance->instanceId,
                    revision: $instance->revision,
                    syncMode: 'noop',
                    validationErrors: $errors,
                );
            }
        }

        $nextStepIdx = $dir === 'prev'
            ? max(0, $curStepIdx - 1)
            : min(max(0, count($actionDef->steps) - 1), $curStepIdx + 1);
        $top['step_index'] = $nextStepIdx;
        $top['data'] = $mergedData;
        $stack[$topIdx] = $top;
        $state['mounted_actions'] = $stack;

        $nextRev = $instance->revision + 1;
        $nextSnapshot = $this->buildSnapshot($ctx, $instance->routeId, $recordId, $state);
        $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);
        $nextInstance = new PanelInstance(
            instanceId: $instance->instanceId,
            panelId: $instance->panelId,
            tenantId: $instance->tenantId,
            principalId: $instance->principalId,
            sessionId: $instance->sessionId,
            routeId: $instance->routeId,
            schemaDefinitionVersion: $instance->schemaDefinitionVersion,
            revision: $nextRev,
            state: $state,
            lastSnapshot: $nextSnapshot,
            expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
        );
        if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
            throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
        }

        return $this->responseEnvelope(
            requestId: $requestId,
            instanceId: $instance->instanceId,
            revision: $nextRev,
            syncMode: 'patch',
            patch: $patch,
        );
    }

    /**
     * @return array<string, mixed>
     */
    private function handleActionCancel(
        RequestContext $ctx,
        PanelInstance $instance,
        string $requestId,
        string $targetId,
    ): array {
        $state = $instance->state;
        $stack = is_array($state['mounted_actions'] ?? null) ? $state['mounted_actions'] : [];
        if ($stack === []) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, 'No mounted action to cancel.');
        }
        $popped = array_pop($stack);
        $state['mounted_actions'] = $stack;
        $nextRev = $instance->revision + 1;
        $recordId = is_string($state['record_id'] ?? null) ? $state['record_id'] : null;
        $nextSnapshot = $this->buildSnapshot($ctx, $instance->routeId, $recordId, $state);
        $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);
        $nextInstance = new PanelInstance(
            instanceId: $instance->instanceId,
            panelId: $instance->panelId,
            tenantId: $instance->tenantId,
            principalId: $instance->principalId,
            sessionId: $instance->sessionId,
            routeId: $instance->routeId,
            schemaDefinitionVersion: $instance->schemaDefinitionVersion,
            revision: $nextRev,
            state: $state,
            lastSnapshot: $nextSnapshot,
            expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
        );
        if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
            throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
        }

        return $this->responseEnvelope(
            requestId: $requestId,
            instanceId: $instance->instanceId,
            revision: $nextRev,
            syncMode: 'patch',
            patch: $patch,
            effects: [['effect_id' => 'mclose-' . $popped['modal_id'], 'type' => 'modal.close', 'payload' => ['modal_id' => $popped['modal_id']]]],
        );
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<string, mixed>
     */
    private function handleTableSelect(
        RequestContext $ctx,
        PanelInstance $instance,
        string $requestId,
        array $payload,
    ): array {
        $selectedIds = is_array($payload['selected_ids'] ?? null)
            ? array_values(array_map('strval', $payload['selected_ids']))
            : [];
        $state = $instance->state;
        $state['table']['selected_ids'] = $selectedIds;
        $nextRev = $instance->revision + 1;
        $nextSnapshot = $this->buildSnapshot($ctx, $instance->routeId, null, $state);
        $patch = JsonPatch::diff($instance->lastSnapshot, $nextSnapshot);
        $nextInstance = new PanelInstance(
            instanceId: $instance->instanceId,
            panelId: $instance->panelId,
            tenantId: $instance->tenantId,
            principalId: $instance->principalId,
            sessionId: $instance->sessionId,
            routeId: $instance->routeId,
            schemaDefinitionVersion: $instance->schemaDefinitionVersion,
            revision: $nextRev,
            state: $state,
            lastSnapshot: $nextSnapshot,
            expiresAtEpochMs: $ctx->clock->nowMillis() + self::INSTANCE_TTL_MS,
        );
        if (! $this->stateStore->compareAndSwap($instance->instanceId, $instance->revision, $nextInstance)) {
            throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent modification detected.');
        }

        return $this->responseEnvelope(
            requestId: $requestId,
            instanceId: $instance->instanceId,
            revision: $nextRev,
            syncMode: 'patch',
            patch: $patch,
        );
    }

    /**
     * @param  array<string, mixed>  $data
     * @return array{0: array<string, mixed>, 1: array<string, list<string>>}
     */
    private function normalizeLocalizedInputs(RequestContext $ctx, ResourceDefinition $resource, array $data): array
    {
        $errors = [];
        foreach ($resource->fields as $field) {
            if ($field->type !== 'decimal' || ! array_key_exists($field->name, $data)) {
                continue;
            }
            $val = $data[$field->name];
            if ($val === null || $val === '') {
                continue;
            }
            try {
                $data[$field->name] = $this->inputParser->parseDecimal($val, $ctx);
            } catch (ProtocolException $e) {
                $errors["data.{$field->name}"][] = $e->getMessage();
            }
        }

        return [$data, $errors];
    }

    /**
     * @param  array<string, mixed>  $data
     * @return array{0: array<string, mixed>, 1: array<string, list<string>>}
     */
    private function validateResourceInput(RequestContext $ctx, ResourceDefinition $resource, array $data): array
    {
        $errors = [];
        foreach ($resource->fields as $field) {
            if (! $field->writable || $field->readonly) {
                continue;
            }
            if ($field->visibleWhenAst !== null && ! ExprAst::evaluate($field->visibleWhenAst, $data)) {
                continue;
            }
            if ($field->disabledWhenAst !== null && ExprAst::evaluate($field->disabledWhenAst, $data)) {
                continue;
            }
            $isRequired = $field->required || ($field->requiredWhenAst !== null && ExprAst::evaluate($field->requiredWhenAst, $data));
            $val = $data[$field->name] ?? null;
            if ($isRequired && ($val === null || $val === '' || ($val === [] && in_array($field->type, ['repeater', 'builder'], true)))) {
                $errors["data.{$field->name}"][] = "{$field->label} is required.";
                continue;
            }
            if ($val === null || $val === '') {
                continue;
            }
            if ($field->type === 'email' && filter_var((string) $val, FILTER_VALIDATE_EMAIL) === false) {
                $errors["data.{$field->name}"][] = "{$field->label} must be a valid email address.";
            }
            if ($field->type === 'decimal' && preg_match('/^-?[0-9]+(?:\.[0-9]+)?$/', (string) $val) !== 1) {
                $errors["data.{$field->name}"][] = "{$field->label} must be a valid decimal number.";
            }
            if ($field->options !== null && ! array_key_exists((string) $val, $field->options)) {
                $errors["data.{$field->name}"][] = "The selected {$field->label} is invalid.";
            }
            if ($field->optionsResource !== null && ! $this->persistence->existsScoped($ctx, $field->optionsResource, (string) $val)) {
                $errors["data.{$field->name}"][] = "The selected {$field->label} is invalid.";
            }
            if ($field->type === 'richtext') {
                $doc = is_string($val) ? json_decode($val, true) : $val;
                if (! is_array($doc)) {
                    $errors["data.{$field->name}"][] = "{$field->label} must be a structured rich-text document.";
                } else {
                    try {
                        $data[$field->name] = $this->richTextProcessor->sanitizeAndVerify($ctx, $doc);
                    } catch (ProtocolException $e) {
                        $errors["data.{$field->name}"][] = $e->getMessage();
                    }
                }
            }
            if ($field->type === 'repeater' && is_array($val)) {
                $cnt = count($val);
                if ($cnt < $field->minItems) {
                    $errors["data.{$field->name}"][] = "{$field->label} requires at least {$field->minItems} item(s).";
                }
                if ($field->maxItems !== null && $cnt > $field->maxItems) {
                    $errors["data.{$field->name}"][] = "{$field->label} allows at most {$field->maxItems} item(s).";
                }
            }
            if ($field->type === 'builder' && is_array($val)) {
                foreach ($val as $bKey => $block) {
                    $bType = is_array($block) ? (string) ($block['type'] ?? '') : '';
                    if ($bType === '' || ! array_key_exists($bType, $field->blocks)) {
                        $errors["data.{$field->name}.{$bKey}"][] = "Unsupported builder block type: {$bType}";
                    }
                }
            }
        }

        return [$data, $errors];
    }

    /**
     * @param  array<string, mixed>  $data
     * @return array<string, mixed>
     */
    private function preparePersistPayload(ResourceDefinition $resource, array $data): array
    {
        foreach ($resource->fields as $f) {
            if (! $f->dehydrated || ($f->disabledWhenAst !== null && ExprAst::evaluate($f->disabledWhenAst, $data))) {
                unset($data[$f->name]);
                continue;
            }
            if ($f->type === 'richtext' && isset($data[$f->name]) && is_array($data[$f->name])) {
                $data[$f->name] = json_encode($data[$f->name], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
            }
        }

        return $data;
    }

    /**
     * @return array{0: ResourceDefinition, 1: string, 2: ?string}
     */
    private function resolveRoute(string $routeId, ?string $recordId): array
    {
        $parts = explode('.', $routeId);
        if (count($parts) !== 2) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, "Unknown route: {$routeId}");
        }
        [$slug, $mode] = $parts;
        $resource = $this->panel->resource($slug);
        if ($resource === null || ! in_array($mode, ['list', 'create', 'edit', 'view'], true)) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, "Unknown route: {$routeId}");
        }

        return [$resource, $mode, $recordId];
    }

    /**
     * @return array<string, mixed>
     */
    private function buildInitialState(RequestContext $ctx, string $routeId, ?string $recordId): array
    {
        $page = $this->resolveCustomPage($routeId);
        if ($page !== null) {
            if ($page->canAccess !== null && ! ($page->canAccess)($ctx)) {
                throw new ProtocolException(ErrorCode::FORBIDDEN, 'Forbidden.');
            }

            return ['page_slug' => $page->slug, 'page_data' => $page->dataProvider !== null ? ($page->dataProvider)($ctx) : []];
        }

        [$resource, $mode] = $this->resolveRoute($routeId, $recordId);

        if ($mode === 'list') {
            if (! $this->policy->authorize($ctx, $resource->slug, 'viewAny')) {
                throw new ProtocolException(ErrorCode::FORBIDDEN, 'Forbidden.');
            }

            return [
                'table' => [
                    'search' => '',
                    'sort' => 'id',
                    'direction' => 'asc',
                    'page' => 1,
                    'per_page' => 15,
                ],
            ];
        }

        if ($mode === 'create') {
            if (! $this->policy->authorize($ctx, $resource->slug, 'create')) {
                throw new ProtocolException(ErrorCode::FORBIDDEN, 'Forbidden.');
            }
            $form = [];
            foreach ($resource->fields as $f) {
                $form[$f->name] = $f->default;
            }

            return ['form' => $form, 'record_id' => null];
        }

        if ($recordId === null) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, 'Missing record ID.');
        }
        $record = $this->persistence->findScopedRecord($ctx, $resource->slug, $recordId);
        if ($record === null) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, 'Record not found.');
        }
        $ability = $mode === 'view' ? 'view' : 'update';
        if (! $this->policy->authorize($ctx, $resource->slug, $ability, $record)) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Forbidden.');
        }
        if ($resource->hydrateRecord !== null) {
            $record = ($resource->hydrateRecord)($record, $ctx, $this->persistence);
        }

        return ['form' => $record, 'record_id' => $recordId];
    }

    private function resolveCustomPage(string $routeId): ?PageDefinition
    {
        if (str_starts_with($routeId, 'dashboard/widgets/')) {
            return new PageDefinition(slug: $routeId, label: 'Widget', sort: -100);
        }
        $slug = str_starts_with($routeId, 'pages.') ? substr($routeId, 6) : $routeId;
        $page = $this->panel->page($slug);
        if ($page !== null) {
            return $page;
        }
        if ($routeId === 'dashboard') {
            return new PageDefinition(slug: 'dashboard', label: 'Dashboard', sort: -100);
        }

        return null;
    }

    private function findWidget(string $widgetId): ?WidgetDefinition
    {
        foreach ($this->panel->widgets as $w) {
            if ($w instanceof WidgetDefinition && $w->id === $widgetId) {
                return $w;
            }
        }

        return null;
    }

    /**
     * @param  array<string, mixed>  $state
     * @return array<string, mixed>
     */
    private function buildSnapshot(RequestContext $ctx, string $routeId, ?string $recordId, array $state): array
    {
        $page = $this->resolveCustomPage($routeId);
        $resource = null;
        $mode = 'page';
        if ($page === null) {
            [$resource, $mode] = $this->resolveRoute($routeId, $recordId);
        }

        $nav = [];
        foreach ($this->panel->pages as $p) {
            if ($p->canAccess !== null && ! ($p->canAccess)($ctx)) {
                continue;
            }
            $nav[] = [
                'slug' => $p->slug,
                'label' => $p->label,
                'route_id' => $p->slug,
                'group' => $p->navigationGroup,
                'cluster' => $p->cluster,
                'sort' => $p->sort,
                'badge' => $p->badge !== null ? ($p->badge)($ctx) : null,
                'badge_color' => $p->badgeColor,
                'active' => $page !== null && $page->slug === $p->slug,
            ];
        }
        foreach ($this->panel->resources as $res) {
            if ($this->policy->authorize($ctx, $res->slug, 'viewAny')) {
                $nav[] = [
                    'slug' => $res->slug,
                    'label' => $res->pluralLabel,
                    'route_id' => "{$res->slug}.list",
                    'group' => $res->navigationGroup,
                    'cluster' => $res->cluster,
                    'sort' => $res->navigationSort,
                    'badge' => $res->navigationBadge !== null ? ($res->navigationBadge)($ctx) : null,
                    'badge_color' => 'primary',
                    'active' => $resource !== null && $res->slug === $resource->slug,
                ];
            }
        }
        usort($nav, static fn (array $a, array $b): int => ($a['sort'] <=> $b['sort']) ?: strcmp((string) $a['label'], (string) $b['label']));

        $breadcrumbs = [['label' => $this->panel->brandName, 'route_id' => 'dashboard']];
        if ($page !== null) {
            if ($page->breadcrumbs !== []) {
                $breadcrumbs = $page->breadcrumbs;
            } else {
                if ($page->cluster !== null) {
                    $breadcrumbs[] = ['label' => $page->cluster, 'route_id' => null];
                }
                if ($page->slug !== 'dashboard') {
                    $breadcrumbs[] = ['label' => $page->label, 'route_id' => $routeId];
                }
            }
        } elseif ($resource !== null) {
            if ($resource->cluster !== null) {
                $breadcrumbs[] = ['label' => $resource->cluster, 'route_id' => null];
            }
            $breadcrumbs[] = ['label' => $resource->pluralLabel, 'route_id' => "{$resource->slug}.list"];
            if ($mode !== 'list') {
                $breadcrumbs[] = ['label' => ucfirst($mode) . ($recordId !== null ? " #{$recordId}" : ''), 'route_id' => $routeId];
            }
        }

        $base = [
            'panel' => [
                'id' => $this->panel->id,
                'brand_name' => $this->panel->brandName,
                'colors' => $this->panel->colors,
                'tenant' => $ctx->tenant === null ? null : [
                    'id' => $ctx->tenant->id,
                    'slug' => $ctx->tenant->slug,
                    'name' => $ctx->tenant->name,
                    'currency' => $ctx->currency,
                ],
                'actor' => [
                    'id' => $ctx->actorId(),
                    'roles' => $ctx->principal->roles ?? [],
                ],
                'locale' => $ctx->locale,
                'timezone' => $ctx->timezone,
            ],
            'navigation' => $nav,
            'navigation_groups' => $this->panel->navigationGroups,
            'clusters' => $this->panel->clusters,
            'breadcrumbs' => $breadcrumbs,
            'route_id' => $routeId,
        ];

        if ($page !== null) {
            if (str_starts_with($routeId, 'dashboard/widgets/')) {
                $widgetId = substr($routeId, strlen('dashboard/widgets/'));
                $widget = $this->findWidget($widgetId);
                if ($widget === null) {
                    throw new ProtocolException(ErrorCode::NOT_FOUND, "Unknown widget: {$widgetId}");
                }
                if ($widget->canView !== null && ! ($widget->canView)($ctx)) {
                    throw new ProtocolException(ErrorCode::FORBIDDEN, "Widget '{$widgetId}' unauthorized.");
                }
                $base['widget'] = [
                    'id' => $widget->id,
                    'kind' => $widget->kind,
                    'label' => $widget->label,
                    'lazy' => $widget->lazy,
                    'poll_interval_seconds' => $widget->pollIntervalSeconds,
                    'data' => $widget->dataProvider !== null ? ($widget->dataProvider)($ctx, $this->persistence, $this->formatter) : [],
                ];
            } else {
                $widgets = [];
                foreach ($this->panel->widgets as $w) {
                    if ($w instanceof WidgetDefinition) {
                        if ($w->canView !== null && ! ($w->canView)($ctx)) {
                            continue;
                        }
                        $widgets[$w->id] = [
                            'id' => $w->id,
                            'kind' => $w->kind,
                            'label' => $w->label,
                            'lazy' => $w->lazy,
                            'poll_interval_seconds' => $w->pollIntervalSeconds,
                            'data' => $w->lazy ? null : ($w->dataProvider !== null ? ($w->dataProvider)($ctx, $this->persistence, $this->formatter) : []),
                        ];
                    }
                }
                $base['widgets'] = $widgets;
            }
            $base['page'] = [
                'slug' => $page->slug,
                'label' => $page->label,
                'cluster' => $page->cluster,
                'data' => $page->dataProvider !== null ? ($page->dataProvider)($ctx) : ($state['page_data'] ?? []),
            ];
            if (isset($state['global_search'])) {
                $base['search'] = $state['global_search'];
            }
            $base['resource'] = null;
            $base['fields'] = [];
            $base['schema'] = [];

            return $base;
        }

        $masked = $this->policy->maskedFields($ctx, $resource->slug);
        $base['resource'] = [
            'slug' => $resource->slug,
            'label' => $resource->label,
            'plural_label' => $resource->pluralLabel,
            'mode' => $mode,
            'record_id' => $recordId,
            'can_create' => $this->policy->authorize($ctx, $resource->slug, 'create'),
            'can_delete' => $this->policy->authorize($ctx, $resource->slug, 'delete'),
        ];

        if ($mode === 'list') {
            $tq = $state['table'] ?? [];
            $extraWhere = [];
            if ($resource->parentResource !== null && $resource->parentForeignKey !== null && isset($tq['parent_id']) && is_string($tq['parent_id']) && $tq['parent_id'] !== '') {
                if (! $this->persistence->existsScoped($ctx, $resource->parentResource, $tq['parent_id'])) {
                    throw new ProtocolException(ErrorCode::NOT_FOUND, "Parent {$resource->parentResource} record not found.");
                }
                $extraWhere[$resource->parentForeignKey] = $tq['parent_id'];
            }
            $tableQuery = new TableQuery(
                search: (string) ($tq['search'] ?? ''),
                sort: (string) ($tq['sort'] ?? 'id'),
                direction: (string) ($tq['direction'] ?? 'asc'),
                page: (int) ($tq['page'] ?? 1),
                perPage: (int) ($tq['per_page'] ?? 15),
                searchableColumns: $resource->searchableColumns,
                sortableColumns: $resource->sortableColumns,
                filters: is_array($tq['filters'] ?? null) ? $tq['filters'] : [],
                queryBuilderAst: is_array($tq['query_builder'] ?? null) ? $tq['query_builder'] : null,
                allowedConstraints: $resource->allowedConstraints,
                groupBy: is_string($tq['group_by'] ?? null) ? $tq['group_by'] : null,
                extraWhereEquals: $extraWhere,
                joinRelation: $resource->joinRelation,
                trashed: (string) ($tq['trashed'] ?? 'without'),
            );
            $pageData = $this->persistence->queryRecords($ctx, $resource->slug, $tableQuery);

            $rows = [];
            $groups = [];
            foreach ($pageData->rows as $row) {
                $cells = [];
                foreach ($resource->columns as $col) {
                    $isMasked = $col->masked || in_array($col->name, $masked, true);
                    $rawAuthorized = ! $isMasked;
                    $rawVal = $row[$col->name] ?? $row[str_replace('.', '_', $col->name)] ?? null;
                    $cells[$col->name] = $this->formatter->formatValue(
                        raw: $rawVal,
                        kind: $col->formatKind,
                        ctx: $ctx,
                        masked: $isMasked,
                        rawAuthorized: $rawAuthorized,
                    );
                }
                $rowPayload = [
                    'id' => (string) $row['id'],
                    'deleted_at' => $row['deleted_at'] ?? null,
                    'can_edit' => $this->policy->authorize($ctx, $resource->slug, 'update', $row),
                    'can_delete' => $this->policy->authorize($ctx, $resource->slug, 'delete', $row),
                    'cells' => $cells,
                ];
                $rows[] = $rowPayload;
                if ($tableQuery->groupBy !== null) {
                    $gk = (string) ($row[$tableQuery->groupBy] ?? 'unassigned');
                    $groups[$gk][] = (string) $row['id'];
                }
            }

            $summaries = [];
            if ($resource->summaries !== [] && $this->persistence instanceof RelationalPersistencePort) {
                $summaries = $this->persistence->summarizeRecords($ctx, $resource->slug, $tableQuery, $resource->summaries);
            }

            $base['table'] = [
                'columns' => array_map(static fn ($c): array => [
                    'name' => $c->name,
                    'label' => $c->label,
                    'sortable' => $c->sortable,
                    'searchable' => $c->searchable,
                ], $resource->columns),
                'visible_columns' => $tq['visible_columns'] ?? array_map(static fn ($c): string => $c->name, $resource->columns),
                'selected_ids' => $tq['selected_ids'] ?? [],
                'query' => $tq,
                'total' => $pageData->total,
                'rows' => $rows,
                'groups' => $groups,
                'summaries' => $summaries,
                'empty_state' => [
                    'heading' => $resource->emptyStateHeading ?? "No {$resource->pluralLabel} found",
                    'description' => $resource->emptyStateDescription ?? 'Try adjusting filters or create a new record.',
                ],
            ];
            $base['fields'] = [];
            $base['schema'] = [];
            if (($state['mounted_actions'] ?? []) !== []) {
                $base['mounted_actions'] = $state['mounted_actions'];
            }

            return $base;
        }

        $form = is_array($state['form'] ?? null) ? $state['form'] : [];
        $schemaNodes = [];
        $fieldValues = [];
        foreach ($resource->fields as $f) {
            $nodeId = NodeId::field('form', $f->name);
            $isMasked = $f->masked || in_array($f->name, $masked, true);
            $val = $isMasked ? null : ($form[$f->name] ?? $f->default);

            $options = $f->options;
            if ($f->optionsResource !== null) {
                $optsPage = $this->persistence->queryRecords($ctx, $f->optionsResource, new TableQuery(perPage: 100));
                $options = [];
                foreach ($optsPage->rows as $optRow) {
                    $options[(string) $optRow['id']] = (string) ($optRow[$f->optionsLabelColumn] ?? $optRow['id']);
                }
            }

            $schemaNodes[] = [
                'node_id' => $nodeId,
                'name' => $f->name,
                'label' => $f->label,
                'type' => $f->type,
                'component' => $f->component,
                'required' => $f->required,
                'readonly' => $mode === 'view' || $f->readonly || ! $f->writable,
                'live' => $f->live,
                'masked' => $isMasked,
                'options' => $options,
                'visible_when' => $f->visibleWhenAst,
                'disabled_when' => $f->disabledWhenAst,
                'required_when' => $f->requiredWhenAst,
                'helper_text' => $f->helperText,
                'formatted' => $this->formatter->formatValue(
                    raw: is_array($val) ? null : $val,
                    kind: $f->formatKind,
                    ctx: $ctx,
                    masked: $isMasked,
                    rawAuthorized: ! $isMasked,
                ),
            ];
            if (! $isMasked) {
                $fieldValues[$nodeId] = $val;
            }
        }

        $base['schema'] = $schemaNodes;
        $base['fields'] = $fieldValues;
        if ($resource->layout !== []) {
            $base['layout'] = array_map(
                static fn (mixed $c): array => $c instanceof LayoutContainer ? $c->toArray() : (array) $c,
                $resource->layout,
            );
        }
        if ($recordId !== null && $resource->relationManagers !== [] && $this->persistence instanceof RelationalPersistencePort) {
            $rels = [];
            foreach ($resource->relationManagers as $rm) {
                $rName = (string) ($rm['name'] ?? '');
                if ($rName === '') {
                    continue;
                }
                if (isset($rm['pivot_table'])) {
                    $rels[$rName] = [
                        'attached' => $this->persistence->queryAttachedPivot(
                            $ctx,
                            (string) $rm['pivot_table'],
                            (string) $rm['parent_column'],
                            $recordId,
                            (string) $rm['related_column'],
                            (string) ($rm['related_resource'] ?? $rName),
                        ),
                        'unattached' => $this->persistence->queryUnattachedPivot(
                            $ctx,
                            (string) $rm['pivot_table'],
                            (string) $rm['parent_column'],
                            $recordId,
                            (string) $rm['related_column'],
                            (string) ($rm['related_resource'] ?? $rName),
                        ),
                    ];
                }
            }
            $base['relations'] = $rels;
        }
        if (($state['mounted_actions'] ?? []) !== []) {
            $base['mounted_actions'] = $state['mounted_actions'];
        }

        return $base;
    }

    /**
     * @param  array<string, mixed>|null  $snapshot
     * @param  list<array<string, mixed>>  $patch
     * @param  array<string, int>  $ackEditSeq
     * @param  array<string, list<string>>  $validationErrors
     * @param  list<array<string, mixed>>  $serverMutations
     * @param  list<array<string, mixed>>  $effects
     * @return array<string, mixed>
     */
    private function responseEnvelope(
        string $requestId,
        string $instanceId,
        int $revision,
        string $syncMode,
        ?array $snapshot = null,
        array $patch = [],
        array $ackEditSeq = [],
        array $validationErrors = [],
        array $serverMutations = [],
        array $effects = [],
    ): array {
        $out = [
            'protocol_version' => self::PROTOCOL_VERSION,
            'request_id' => $requestId,
            'instance_id' => $instanceId,
            'revision' => $revision,
            'schema_definition_version' => $this->panel->schemaDefinitionVersion,
            'ack_edit_seq' => $ackEditSeq,
            'sync_mode' => $syncMode,
            'validation_errors' => $validationErrors,
            'server_mutations' => $serverMutations,
            'effects' => $effects,
        ];
        if ($syncMode === 'snapshot') {
            $out['snapshot'] = $snapshot ?? [];
        } elseif ($syncMode === 'patch') {
            $out['patch'] = $patch;
        }

        return $out;
    }

    private function generateInstanceId(RequestContext $ctx): string
    {
        return 'inst-' . bin2hex(random_bytes(12)) . '-' . substr(hash('sha256', $ctx->panelId . ':' . $ctx->actorId()), 0, 8);
    }
}
