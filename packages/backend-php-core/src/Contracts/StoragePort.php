<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

interface StoragePort
{
    public function putQuarantine(string $objectKey, string $bytes): void;

    public function existsQuarantine(string $objectKey): bool;

    public function promoteToDurable(string $quarantineKey, string $durableKey): void;

    public function existsDurable(string $durableKey): bool;

    public function deleteQuarantine(string $objectKey): void;
}
