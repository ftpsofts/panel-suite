<?php

declare(strict_types=1);

namespace PanelSuite\State\Redis;

use PanelSuite\Core\Contracts\LockLease;
use PanelSuite\Core\Contracts\LockPort;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\ProtocolException;
use Redis;
use Throwable;

/**
 * Distributed Redis LockPort with monotonic fencing tokens and Lua ownership checks (ADR-0003, FLT-05).
 */
final class RedisLockManager implements LockPort
{
    private ?Redis $client = null;

    public function __construct(
        private readonly string $host = '127.0.0.1',
        private readonly int $port = 6379,
        private readonly float $timeoutSec = 1.5,
        private readonly ?string $password = null,
        private readonly string $prefix = 'ps:lock:',
    ) {}

    public function acquire(string $resourceKey, string $ownerToken, int $ttlMs = 30_000): ?LockLease
    {
        $lockKey = $this->prefix . 'k:' . $resourceKey;
        $fenceKey = $this->prefix . 'fence:' . $resourceKey;

        $lua = <<<'LUA'
local ok = redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', tonumber(ARGV[2]))
if not ok then
  return 0
end
return redis.call('INCR', KEYS[2])
LUA;

        try {
            $token = (int) $this->redis()->eval($lua, [$lockKey, $fenceKey, $ownerToken, (string) max(100, $ttlMs)], 2);
            if ($token <= 0) {
                return null;
            }

            return new LockLease($resourceKey, $ownerToken, $token, $ttlMs);
        } catch (Throwable) {
            $this->disconnect();
            throw new ProtocolException(ErrorCode::STATE_STORE_UNAVAILABLE, 'Distributed lock store unavailable.');
        }
    }

    public function release(string $resourceKey, string $ownerToken): bool
    {
        $lockKey = $this->prefix . 'k:' . $resourceKey;
        $lua = <<<'LUA'
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
LUA;

        try {
            return (int) $this->redis()->eval($lua, [$lockKey, $ownerToken], 1) === 1;
        } catch (Throwable) {
            $this->disconnect();

            return false;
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
            throw new ProtocolException(ErrorCode::STATE_STORE_UNAVAILABLE, 'Distributed lock store unavailable.');
        }
        if ($this->password !== null && $this->password !== '') {
            if (! $client->auth($this->password)) {
                throw new ProtocolException(ErrorCode::STATE_STORE_UNAVAILABLE, 'Distributed lock store authentication failed.');
            }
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
