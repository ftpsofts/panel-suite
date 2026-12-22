<?php

declare(strict_types=1);

namespace PanelSuite\Laravel\Storage;

use PanelSuite\Core\Contracts\StoragePort;

/**
 * Filesystem-backed quarantine and durable storage adapter keeping quarantine/durable paths strictly separated.
 */
final readonly class LocalStorageAdapter implements StoragePort
{
    public function __construct(
        private string $quarantineRoot,
        private string $durableRoot,
    ) {}

    public function putQuarantine(string $objectKey, string $bytes): void
    {
        $path = $this->safePath($this->quarantineRoot, $objectKey);
        $dir = dirname($path);
        if (! is_dir($dir)) {
            mkdir($dir, 0770, true);
        }
        file_put_contents($path, $bytes);
    }

    public function existsQuarantine(string $objectKey): bool
    {
        return is_file($this->safePath($this->quarantineRoot, $objectKey));
    }

    public function promoteToDurable(string $quarantineKey, string $durableKey): void
    {
        $src = $this->safePath($this->quarantineRoot, $quarantineKey);
        $dst = $this->safePath($this->durableRoot, $durableKey);
        $dir = dirname($dst);
        if (! is_dir($dir)) {
            mkdir($dir, 0770, true);
        }
        if (is_file($src)) {
            copy($src, $dst);
            @unlink($src);
        }
    }

    public function existsDurable(string $durableKey): bool
    {
        return is_file($this->safePath($this->durableRoot, $durableKey));
    }

    public function deleteQuarantine(string $objectKey): void
    {
        $path = $this->safePath($this->quarantineRoot, $objectKey);
        if (is_file($path)) {
            @unlink($path);
        }
    }

    private function safePath(string $root, string $objectKey): string
    {
        if (str_contains($objectKey, '..') || str_contains($objectKey, "\0")) {
            throw new \InvalidArgumentException('Unsafe object key.');
        }

        return rtrim($root, '/') . '/' . ltrim($objectKey, '/');
    }
}
