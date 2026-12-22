<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

use DateTimeImmutable;

interface ClockPort
{
    public function nowUtc(): DateTimeImmutable;

    public function nowMillis(): int;
}
