<?php

declare(strict_types=1);

namespace PanelSuite\Persistence\Pdo;

use DateTimeImmutable;
use DateTimeZone;
use PanelSuite\Core\Contracts\OutboxPort;
use PanelSuite\Core\Contracts\RequestContext;
use PDO;

final readonly class PdoOutboxStore implements OutboxPort
{
    public function __construct(private PDO $pdo) {}

    public function enqueue(RequestContext $ctx, string $effectId, string $topic, array $payload): void
    {
        $chk = $this->pdo->prepare('SELECT 1 FROM ps_outbox WHERE effect_id = ? LIMIT 1');
        $chk->execute([$effectId]);
        if ($chk->fetchColumn() !== false) {
            return;
        }
        $now = (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Y-m-d\TH:i:s\Z');
        $this->pdo->prepare('INSERT INTO ps_outbox (id, tenant_id, effect_id, topic, payload_json, status, attempts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute(['obx-' . bin2hex(random_bytes(8)), $ctx->tenantId() ?? 'global', $effectId, $topic, json_encode($payload, JSON_THROW_ON_ERROR), 'pending', 0, $now]);
    }

    public function pending(?string $tenantId = null, int $limit = 100): array
    {
        if ($tenantId !== null) {
            $stmt = $this->pdo->prepare("SELECT * FROM ps_outbox WHERE status = 'pending' AND tenant_id = ? ORDER BY created_at ASC LIMIT ?");
            $stmt->execute([$tenantId, $limit]);
        } else {
            $stmt = $this->pdo->prepare("SELECT * FROM ps_outbox WHERE status = 'pending' ORDER BY created_at ASC LIMIT ?");
            $stmt->execute([$limit]);
        }

        return $stmt->fetchAll(PDO::FETCH_ASSOC) ?: [];
    }

    public function markDispatched(string $effectId): bool
    {
        $stmt = $this->pdo->prepare("UPDATE ps_outbox SET status = 'dispatched' WHERE effect_id = ?");
        $stmt->execute([$effectId]);

        return $stmt->rowCount() > 0;
    }
}
