<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

use DateTimeImmutable;
use DateTimeZone;

final readonly class FixedClock implements ClockPort
{
    public DateTimeImmutable $instant;

    public function __construct(string $isoUtc = '2026-12-22T12:00:00Z')
    {
        $this->instant = (new DateTimeImmutable($isoUtc))->setTimezone(new DateTimeZone('UTC'));
    }

    public function nowUtc(): DateTimeImmutable
    {
        return $this->instant;
    }

    public function nowMillis(): int
    {
        return (int) $this->instant->format('U') * 1000 + (int) $this->instant->format('v');
    }
}
