<?php

declare(strict_types=1);

namespace PanelSuite\Core\Protocol;

/**
 * Server-to-client RFC 6902 patch generator with prototype-pollution path validation.
 */
final class JsonPatch
{
    /**
     * @param  array<string, mixed>  $from
     * @param  array<string, mixed>  $to
     * @return list<array<string, mixed>>
     */
    public static function diff(array $from, array $to, string $prefix = ''): array
    {
        $ops = [];

        foreach ($from as $key => $oldVal) {
            $escaped = self::escapePointer((string) $key);
            $path = $prefix . '/' . $escaped;
            self::assertSafePath($path);

            if (! array_key_exists($key, $to)) {
                $ops[] = ['op' => 'remove', 'path' => $path];
                continue;
            }

            $newVal = $to[$key];
            if ($oldVal === $newVal) {
                continue;
            }

            if (is_array($oldVal) && is_array($newVal) && ! array_is_list($oldVal) && ! array_is_list($newVal)) {
                array_push($ops, ...self::diff($oldVal, $newVal, $path));
            } else {
                $ops[] = ['op' => 'replace', 'path' => $path, 'value' => $newVal];
            }
        }

        foreach ($to as $key => $newVal) {
            if (! array_key_exists($key, $from)) {
                $path = $prefix . '/' . self::escapePointer((string) $key);
                self::assertSafePath($path);
                $ops[] = ['op' => 'add', 'path' => $path, 'value' => $newVal];
            }
        }

        return $ops;
    }

    private static function escapePointer(string $token): string
    {
        return str_replace(['~', '/'], ['~0', '~1'], $token);
    }

    private static function unescapePointer(string $token): string
    {
        return str_replace(['~1', '~0'], ['/', '~'], $token);
    }

    /**
     * @param  array<string, mixed>  $doc
     * @param  list<array<string, mixed>>  $ops
     * @return array<string, mixed>
     */
    public static function apply(array $doc, array $ops): array
    {
        foreach ($ops as $op) {
            $kind = (string) ($op['op'] ?? '');
            $path = (string) ($op['path'] ?? '');
            self::assertSafePath($path);
            $segments = array_map([self::class, 'unescapePointer'], explode('/', ltrim($path, '/')));
            if ($segments === ['']) {
                continue;
            }
            $cursor = &$doc;
            $last = count($segments) - 1;
            for ($i = 0; $i < $last; $i++) {
                $seg = $segments[$i];
                if (! isset($cursor[$seg]) || ! is_array($cursor[$seg])) {
                    $cursor[$seg] = [];
                }
                $cursor = &$cursor[$seg];
            }
            $leaf = $segments[$last];
            if ($kind === 'remove') {
                unset($cursor[$leaf]);
            } elseif ($kind === 'add' || $kind === 'replace') {
                $cursor[$leaf] = $op['value'] ?? null;
            }
        }

        return $doc;
    }

    private static function assertSafePath(string $path): void
    {
        if (preg_match('#(?:^|/)(?:__proto__|constructor|prototype)(?:/|$)#', $path) === 1) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Unsafe RFC 6902 patch path rejected: {$path}");
        }
    }
}
