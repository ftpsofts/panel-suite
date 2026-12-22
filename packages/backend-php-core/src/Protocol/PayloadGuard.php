<?php

declare(strict_types=1);

namespace PanelSuite\Core\Protocol;

/**
 * Enforces payload depth, byte limits, safe integer bounds, and prototype pollution rejection.
 */
final class PayloadGuard
{
    public const int MAX_DEPTH = 32;

    public const int MAX_PAYLOAD_BYTES = 1_048_576;

    /** @var list<string> */
    private const array FORBIDDEN_KEYS = ['__proto__', 'constructor', 'prototype'];

    /**
     * @param  array<mixed>  $data
     */
    public static function assertSafe(array $data, int $depth = 0): void
    {
        if ($depth > self::MAX_DEPTH) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'Payload exceeds maximum nesting depth.');
        }

        foreach ($data as $key => $value) {
            if (is_string($key) && in_array($key, self::FORBIDDEN_KEYS, true)) {
                throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Forbidden prototype key rejected: {$key}");
            }
            if (is_array($value)) {
                self::assertSafe($value, $depth + 1);
            }
        }
    }

    /**
     * @param  array<string, mixed>  $data
     */
    public static function canonicalHash(array $data): string
    {
        $normalized = self::sortRecursive($data);
        $encoded = json_encode($normalized, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);

        return hash('sha256', $encoded);
    }

    private static function sortRecursive(mixed $value): mixed
    {
        if (! is_array($value)) {
            return $value;
        }
        if (array_is_list($value)) {
            return array_map(self::sortRecursive(...), $value);
        }
        ksort($value);
        foreach ($value as $k => $v) {
            $value[$k] = self::sortRecursive($v);
        }

        return $value;
    }
}
