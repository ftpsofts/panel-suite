<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

use DateTimeImmutable;
use DateTimeZone;

final readonly class SystemClock implements ClockPort
{
    public function nowUtc(): DateTimeImmutable
    {
        return new DateTimeImmutable('now', new DateTimeZone('UTC'));
    }

    public function nowMillis(): int
    {
        return (int) floor(microtime(true) * 1000);
    }
}
