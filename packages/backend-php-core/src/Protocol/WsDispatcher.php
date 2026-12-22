<?php

declare(strict_types=1);

namespace PanelSuite\Core\Protocol;

use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Schema\PanelDefinition;

/**
 * Authenticated WebSocket dispatcher & tenant-scoped subscription broker (PS-PROTO-001, ADR-0001).
 * Shares identical authorization, origin checks, CAS, and idempotency semantics with HTTP.
 */
final class WsDispatcher
{
    /** @var array<int|string, array{panel_id: string, tenant_id: ?string, actor_id: string}> */
    private array $connections = [];

    public function __construct(
        private readonly PanelDefinition $panel,
        private readonly PanelDispatcher $dispatcher,
    ) {}

    public function authenticateConnection(int|string $connId, RequestContext $ctx): void
    {
        if ($ctx->principal === null) {
            throw new ProtocolException(ErrorCode::UNAUTHENTICATED, 'WebSocket authentication required.');
        }
        if ($ctx->panelId !== $this->panel->id) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'WebSocket panel mismatch.');
        }
        $origin = $ctx->trustedOrigin;
        if ($this->panel->allowedOrigins !== [] && ! in_array('*', $this->panel->allowedOrigins, true)) {
            $allowed = false;
            $reqHost = parse_url($origin, PHP_URL_HOST);
            foreach ($this->panel->allowedOrigins as $cand) {
                if ($cand === $origin || (parse_url($cand, PHP_URL_HOST) === $reqHost && $reqHost !== null)) {
                    $allowed = true;
                    break;
                }
            }
            if (! $allowed) {
                throw new ProtocolException(ErrorCode::FORBIDDEN, 'Untrusted WebSocket Origin.');
            }
        }

        // Validate actor panel/tenant access upfront via a synthetic capability/access check on dispatcher ping
        $this->dispatcher->dispatch($ctx, [
            'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
            'request_id' => 'ws-auth-' . $connId,
            'panel_id' => $this->panel->id,
            'instance_id' => 'ws-handshake-' . $connId,
            'schema_definition_version' => $this->panel->schemaDefinitionVersion,
            'base_revision' => 0,
            'operation' => 'ping',
            'target_id' => 'ws/handshake',
            'payload' => [],
        ]);

        $this->connections[$connId] = [
            'panel_id' => $ctx->panelId,
            'tenant_id' => $ctx->tenantId(),
            'actor_id' => $ctx->actorId(),
        ];
    }

    public function disconnect(int|string $connId): void
    {
        unset($this->connections[$connId]);
    }

    /**
     * @param  array<string, mixed>  $envelope
     * @return array<string, mixed>
     */
    public function handleMessage(int|string $connId, RequestContext $ctx, array $envelope): array
    {
        if (! isset($this->connections[$connId])) {
            throw new ProtocolException(ErrorCode::UNAUTHENTICATED, 'WebSocket connection not authenticated.');
        }
        $binding = $this->connections[$connId];
        if ($binding['tenant_id'] !== $ctx->tenantId() || $binding['actor_id'] !== $ctx->actorId()) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'WebSocket binding mismatch.');
        }

        return $this->dispatcher->dispatch($ctx, $envelope);
    }

    /**
     * Returns connection IDs strictly scoped to the given tenant & optional actor for push fanout.
     *
     * @return list<int|string>
     */
    public function subscribedConnections(?string $tenantId, ?string $actorId = null): array
    {
        $targets = [];
        foreach ($this->connections as $connId => $meta) {
            if ($meta['tenant_id'] !== $tenantId) {
                continue;
            }
            if ($actorId !== null && $meta['actor_id'] !== $actorId) {
                continue;
            }
            $targets[] = $connId;
        }

        return $targets;
    }
}
