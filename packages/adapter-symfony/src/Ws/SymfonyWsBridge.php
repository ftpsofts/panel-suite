<?php

declare(strict_types=1);

namespace PanelSuite\Symfony\Ws;

use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Core\Protocol\WsDispatcher;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\Symfony\Http\SymfonyRequestContextFactory;
use Symfony\Component\HttpFoundation\Request;

/**
 * Symfony WebSocket transport adapter delegating strictly to core WsDispatcher.
 * Shares identical auth, tenant origin, and CSRF/CAS guarantees with HTTP.
 */
final class SymfonyWsBridge
{
    private WsDispatcher $ws;

    public function __construct(
        PanelDefinition $panel,
        PanelDispatcher $dispatcher,
        private readonly SymfonyRequestContextFactory $contextFactory,
    ) {
        $this->ws = new WsDispatcher($panel, $dispatcher);
    }

    public function onOpen(int|string $connId, Request $handshakeRequest, string $panelId): RequestContext
    {
        $ctx = $this->contextFactory->fromHttpRequest($handshakeRequest, $panelId);
        $this->ws->authenticateConnection($connId, $ctx);

        return $ctx;
    }

    /**
     * @return array<string, mixed>
     */
    public function onMessage(int|string $connId, RequestContext $ctx, string $rawFrame): array
    {
        $decoded = json_decode($rawFrame, true);
        if (! is_array($decoded)) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'Malformed WebSocket JSON frame.');
        }

        return $this->ws->handleMessage($connId, $ctx, $decoded);
    }

    public function onClose(int|string $connId): void
    {
        $this->ws->disconnect($connId);
    }

    /**
     * @return list<int|string>
     */
    public function subscribedConnections(?string $tenantId, ?string $actorId = null): array
    {
        return $this->ws->subscribedConnections($tenantId, $actorId);
    }
}
