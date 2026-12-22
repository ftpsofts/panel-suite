<?php

declare(strict_types=1);

namespace PanelSuite\Core\Protocol;

use PanelSuite\Core\Contracts\ConditionalUpdatePort;
use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\TableQuery;

/**
 * Durable inbox notification & toast/broadcast helper scoped strictly to actor + tenant (PS-NOTIFY-001).
 */
final class NotificationService
{
    public function __construct(private readonly PersistencePort $persistence) {}

    /**
     * @return array<string, mixed>
     */
    public function sendToActorInbox(RequestContext $ctx, string $title, ?string $body = null, ?string $targetUserId = null): array
    {
        if ($ctx->principal === null || $ctx->tenantId() === null) {
            throw new ProtocolException(ErrorCode::UNAUTHENTICATED, 'Authenticated tenant context required.');
        }

        return $this->persistence->createRecord($ctx, 'notifications', [
            'id' => 'ntf-' . bin2hex(random_bytes(8)),
            'user_id' => $targetUserId ?? $ctx->actorId(),
            'title' => $title,
            'body' => $body,
            'read_at' => null,
        ]);
    }

    /**
     * @return list<array<string, mixed>>
     */
    public function listInbox(RequestContext $ctx, bool $unreadOnly = false): array
    {
        if ($ctx->principal === null || $ctx->tenantId() === null) {
            throw new ProtocolException(ErrorCode::UNAUTHENTICATED, 'Authenticated tenant context required.');
        }

        $page = $this->persistence->queryRecords($ctx, 'notifications', new TableQuery(
            sort: 'created_at',
            direction: 'desc',
            page: 1,
            perPage: 50,
            sortableColumns: ['id', 'created_at'],
            extraWhereEquals: ['user_id' => $ctx->actorId()],
        ));

        $rows = [];
        foreach ($page->rows as $row) {
            if ($unreadOnly && $row['read_at'] !== null) {
                continue;
            }
            $rows[] = $row;
        }

        return $rows;
    }

    /**
     * @return array<string, mixed>
     */
    public function markRead(RequestContext $ctx, string $notificationId): array
    {
        $existing = $this->persistence->findScopedRecord($ctx, 'notifications', $notificationId);
        if ($existing === null) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, 'Notification not found.');
        }
        if ((string) ($existing['user_id'] ?? '') !== $ctx->actorId()) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Notification belongs to another user.');
        }
        if (! $this->persistence instanceof ConditionalUpdatePort) {
            throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'ConditionalUpdatePort required.');
        }

        $now = $ctx->clock->nowUtc()->format('Y-m-d\TH:i:s\Z');

        return $this->persistence->updateRecordConditional(
            $ctx,
            'notifications',
            $notificationId,
            ['user_id' => $ctx->actorId()],
            ['read_at' => $now],
        ) ?? $existing;
    }
}
