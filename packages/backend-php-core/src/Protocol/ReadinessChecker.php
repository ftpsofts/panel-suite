<?php

declare(strict_types=1);

namespace PanelSuite\Core\Protocol;

use PanelSuite\Core\Contracts\LockPort;
use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\StateStorePort;

/**
 * Multi-worker readiness check (/health/ready) verifying DB, StateStore, and LockPort without credential leakage (FLT-04).
 */
final readonly class ReadinessChecker
{
    public function __construct(
        private PersistencePort $persistence,
        private StateStorePort $stateStore,
        private ?LockPort $lock = null,
    ) {}

    /**
     * @return array{http_status: int, ready: bool, checks: array<string, string>}
     */
    public function check(): array
    {
        $dbOk = $this->persistence->healthCheck();
        $stateOk = $this->stateStore->healthCheck();
        $lockOk = $this->lock === null || $this->lock->healthCheck();
        $ready = $dbOk && $stateOk && $lockOk;

        return [
            'http_status' => $ready ? 200 : 503,
            'ready' => $ready,
            'checks' => [
                'database' => $dbOk ? 'ok' : 'unavailable',
                'state_store' => $stateOk ? 'ok' : 'unavailable',
                'locks' => $lockOk ? 'ok' : 'unavailable',
            ],
        ];
    }
}
