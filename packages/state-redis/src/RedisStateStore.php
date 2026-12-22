<?php

declare(strict_types=1);

namespace PanelSuite\State\Redis;

use PanelSuite\Core\Contracts\PanelInstance;
use PanelSuite\Core\Contracts\StateStorePort;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\ProtocolException;
use Redis;
use Throwable;

/**
 * Multi-worker Redis StateStorePort using atomic Lua compare-and-swap (ADR-0001, ADR-0003).
 * Never falls back silently to in-memory storage during outage (FLT-04).
 */
final class RedisStateStore implements StateStorePort
{
    private ?Redis $client = null;

    public function __construct(
        private readonly string $host = '127.0.0.1',
        private readonly int $port = 6379,
        private readonly float $timeoutSec = 1.5,
        private readonly ?string $password = null,
        private readonly int $database = 0,
        private readonly string $keyPrefix = 'ps:inst:',
    ) {}

    public function load(string $instanceId): ?PanelInstance
    {
        try {
            $raw = $this->redis()->hGet($this->key($instanceId), 'payload');
            if (! is_string($raw) || $raw === '') {
                return null;
            }
            $data = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);

            return new PanelInstance(
                instanceId: (string) $data['instance_id'],
                panelId: (string) $data['panel_id'],
                tenantId: $data['tenant_id'] !== null ? (string) $data['tenant_id'] : null,
                principalId: (string) $data['principal_id'],
                sessionId: $data['session_id'] !== null ? (string) $data['session_id'] : null,
                routeId: (string) $data['route_id'],
                schemaDefinitionVersion: (string) $data['schema_definition_version'],
                revision: (int) $data['revision'],
                state: is_array($data['state']) ? $data['state'] : [],
                lastSnapshot: is_array($data['last_snapshot']) ? $data['last_snapshot'] : [],
                expiresAtEpochMs: (int) $data['expires_at_epoch_ms'],
            );
        } catch (ProtocolException $e) {
            throw $e;
        } catch (Throwable) {
            $this->disconnect();
            throw new ProtocolException(ErrorCode::STATE_STORE_UNAVAILABLE, 'Distributed state store unavailable.');
        }
    }

    public function create(PanelInstance $instance): void
    {
        $ttlMs = max(1000, $instance->expiresAtEpochMs - (int) floor(microtime(true) * 1000));
        $payload = json_encode($this->serialize($instance), JSON_THROW_ON_ERROR);

        $lua = <<<'LUA'
if redis.call('EXISTS', KEYS[1]) == 1 then
  return 0
end
redis.call('HSET', KEYS[1], 'rev', ARGV[1], 'payload', ARGV[2])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[3]))
return 1
LUA;

        try {
            $res = $this->redis()->eval($lua, [$this->key($instance->instanceId), (string) $instance->revision, $payload, (string) $ttlMs], 1);
            if ((int) $res !== 1) {
                throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Panel instance already exists.');
            }
        } catch (ProtocolException $e) {
            throw $e;
        } catch (Throwable) {
            $this->disconnect();
            throw new ProtocolException(ErrorCode::STATE_STORE_UNAVAILABLE, 'Distributed state store unavailable.');
        }
    }

    public function compareAndSwap(string $instanceId, int $expectedRevision, PanelInstance $next): bool
    {
        $ttlMs = max(1000, $next->expiresAtEpochMs - (int) floor(microtime(true) * 1000));
        $payload = json_encode($this->serialize($next), JSON_THROW_ON_ERROR);

        $lua = <<<'LUA'
local cur = redis.call('HGET', KEYS[1], 'rev')
if not cur or tonumber(cur) ~= tonumber(ARGV[1]) then
  return 0
end
redis.call('HSET', KEYS[1], 'rev', ARGV[2], 'payload', ARGV[3])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[4]))
return 1
LUA;

        try {
            $res = $this->redis()->eval(
                $lua,
                [$this->key($instanceId), (string) $expectedRevision, (string) $next->revision, $payload, (string) $ttlMs],
                1,
            );

            return (int) $res === 1;
        } catch (ProtocolException $e) {
            throw $e;
        } catch (Throwable) {
            $this->disconnect();
            throw new ProtocolException(ErrorCode::STATE_STORE_UNAVAILABLE, 'Distributed state store unavailable.');
        }
    }

    public function delete(string $instanceId): void
    {
        try {
            $this->redis()->del($this->key($instanceId));
        } catch (Throwable) {
            $this->disconnect();
            throw new ProtocolException(ErrorCode::STATE_STORE_UNAVAILABLE, 'Distributed state store unavailable.');
        }
    }

    public function healthCheck(): bool
    {
        try {
            $pong = $this->redis()->ping();

            return $pong === true || $pong === '+PONG' || $pong === 'PONG';
        } catch (Throwable) {
            $this->disconnect();

            return false;
        }
    }

    private function key(string $instanceId): string
    {
        return $this->keyPrefix . $instanceId;
    }

    /**
     * @return array<string, mixed>
     */
    private function serialize(PanelInstance $instance): array
    {
        return [
            'instance_id' => $instance->instanceId,
            'panel_id' => $instance->panelId,
            'tenant_id' => $instance->tenantId,
            'principal_id' => $instance->principalId,
            'session_id' => $instance->sessionId,
            'route_id' => $instance->routeId,
            'schema_definition_version' => $instance->schemaDefinitionVersion,
            'revision' => $instance->revision,
            'state' => $instance->state,
            'last_snapshot' => $instance->lastSnapshot,
            'expires_at_epoch_ms' => $instance->expiresAtEpochMs,
        ];
    }

    private function redis(): Redis
    {
        if ($this->client !== null) {
            try {
                if ($this->client->ping()) {
                    return $this->client;
                }
            } catch (Throwable) {
                $this->disconnect();
            }
        }

        $client = new Redis;
        if (! @$client->connect($this->host, $this->port, $this->timeoutSec)) {
            throw new ProtocolException(ErrorCode::STATE_STORE_UNAVAILABLE, 'Distributed state store unavailable.');
        }
        if ($this->password !== null && $this->password !== '') {
            if (! $client->auth($this->password)) {
                throw new ProtocolException(ErrorCode::STATE_STORE_UNAVAILABLE, 'Distributed state store authentication failed.');
            }
        }
        if ($this->database !== 0) {
            $client->select($this->database);
        }
        $this->client = $client;

        return $this->client;
    }

    private function disconnect(): void
    {
        if ($this->client !== null) {
            try {
                $this->client->close();
            } catch (Throwable) {
            }
            $this->client = null;
        }
    }
}
