<?php

declare(strict_types=1);

namespace PanelSuite\State\Database;

use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Database\ConnectionInterface;
use PanelSuite\Core\Contracts\OutboxPort;
use PanelSuite\Core\Contracts\RequestContext;

/**
 * Transactional Outbox persisted in the same DB transaction as domain writes (ADR-0003).
 */
final readonly class DatabaseOutboxStore implements OutboxPort
{
    public function __construct(
        private ConnectionInterface $db,
        private string $table = 'ps_outbox',
    ) {}

    public function enqueue(RequestContext $ctx, string $effectId, string $topic, array $payload): void
    {
        $exists = $this->db->table($this->table)->where('effect_id', '=', $effectId)->exists();
        if ($exists) {
            return;
        }
        $now = (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Y-m-d\TH:i:s\Z');

        $this->db->table($this->table)->insert([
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
        $q = $this->db->table($this->table)->where('status', '=', 'pending');
        if ($tenantId !== null) {
            $q->where('tenant_id', '=', $tenantId);
        }

        return $q->orderBy('created_at', 'asc')->limit($limit)->get()
            ->map(static fn (object $row): array => (array) $row)
            ->all();
    }

    public function markDispatched(string $effectId): bool
    {
        return $this->db->table($this->table)
            ->where('effect_id', '=', $effectId)
            ->update(['status' => 'dispatched']) > 0;
    }
}
