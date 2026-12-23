<?php

declare(strict_types=1);

namespace PanelSuite\Persistence\Doctrine;

use DateTimeImmutable;
use DateTimeZone;
use Doctrine\DBAL\Connection;
use PanelSuite\Core\Contracts\OutboxPort;
use PanelSuite\Core\Contracts\RequestContext;

/**
 * Doctrine DBAL transactional outbox store (ADR-0003).
 */
final readonly class DoctrineOutboxStore implements OutboxPort
{
    public function __construct(private Connection $conn) {}

    public function enqueue(RequestContext $ctx, string $effectId, string $topic, array $payload): void
    {
        if ($this->conn->fetchOne('SELECT 1 FROM ps_outbox WHERE effect_id = ? LIMIT 1', [$effectId]) !== false) {
            return;
        }
        $now = (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Y-m-d\TH:i:s\Z');

        $this->conn->insert('ps_outbox', [
            'id' => 'obx-' . bin2hex(random_bytes(8)),
            'tenant_id' => $ctx->tenantId() ?? 'global',
            'effect_id' => $effectId,
            'topic' => $topic,
            'payload_json' => json_encode($payload, JSON_THROW_ON_ERROR),
            'status' => 'pending',
            'attempts' => 0,
            'created_at' => $now,
        ]);
    }

    public function pending(?string $tenantId = null, int $limit = 100): array
    {
        $sql = "SELECT * FROM ps_outbox WHERE status = 'pending'";
        $params = [];
        if ($tenantId !== null) {
            $sql .= ' AND tenant_id = ?';
            $params[] = $tenantId;
        }
        $sql .= ' ORDER BY created_at ASC LIMIT ' . max(1, $limit);

        return $this->conn->fetchAllAssociative($sql, $params);
    }

    public function markDispatched(string $effectId): bool
    {
        return $this->conn->update('ps_outbox', ['status' => 'dispatched'], ['effect_id' => $effectId]) > 0;
    }
}
