<?php

declare(strict_types=1);

namespace PanelSuite\Core\Plugins;

/**
 * Pure-PHP SemVer parser and constraint matcher (^, ~, >=, <=, >, <, *, exact).
 */
final class SemVer
{
    /**
     * @return array{0: int, 1: int, 2: int, 3: string}
     */
    public static function parse(string $version): array
    {
        $clean = ltrim(trim($version), 'vV');
        if (! preg_match('/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/', $clean, $m)) {
            throw new \InvalidArgumentException("Invalid SemVer version: {$version}");
        }

        return [(int) $m[1], (int) $m[2], (int) $m[3], $m[4] ?? ''];
    }

    public static function compare(string $a, string $b): int
    {
        [$ma, $mia, $pa, $preA] = self::parse($a);
        [$mb, $mib, $pb, $preB] = self::parse($b);
        $cmp = [$ma, $mia, $pa] <=> [$mb, $mib, $pb];
        if ($cmp !== 0) {
            return $cmp;
        }
        if ($preA === $preB) {
            return 0;
        }
        if ($preA === '') {
            return 1;
        }
        if ($preB === '') {
            return -1;
        }

        return strcmp($preA, $preB);
    }

    public static function satisfies(string $version, string $range): bool
    {
        $range = trim($range);
        if ($range === '' || $range === '*') {
            self::parse($version);

            return true;
        }

        foreach (preg_split('/\s*\|\|\s*/', $range) ?: [] as $orBranch) {
            $branchOk = true;
            foreach (preg_split('/\s+/', trim($orBranch)) ?: [] as $token) {
                if ($token === '') {
                    continue;
                }
                if (! self::matchesToken($version, $token)) {
                    $branchOk = false;
                    break;
                }
            }
            if ($branchOk) {
                return true;
            }
        }

        return false;
    }

    private static function matchesToken(string $version, string $token): bool
    {
        [$maj, $min, $pat] = self::parse($version);

        if (str_starts_with($token, '^')) {
            [$bmaj, $bmin, $bpat] = self::parse(substr($token, 1));
            if (self::compare($version, "{$bmaj}.{$bmin}.{$bpat}") < 0) {
                return false;
            }
            if ($bmaj > 0) {
                return $maj === $bmaj;
            }
            if ($bmin > 0) {
                return $maj === 0 && $min === $bmin;
            }

            return $maj === 0 && $min === 0 && $pat === $bpat;
        }

        if (str_starts_with($token, '~')) {
            [$bmaj, $bmin, $bpat] = self::parse(substr($token, 1));

            return self::compare($version, "{$bmaj}.{$bmin}.{$bpat}") >= 0
                && $maj === $bmaj
                && $min === $bmin;
        }

        foreach (['>=', '<=', '>', '<', '='] as $op) {
            if (str_starts_with($token, $op)) {
                $target = trim(substr($token, strlen($op)));
                $cmp = self::compare($version, $target);

                return match ($op) {
                    '>=' => $cmp >= 0,
                    '<=' => $cmp <= 0,
                    '>' => $cmp > 0,
                    '<' => $cmp < 0,
                    '=' => $cmp === 0,
                };
            }
        }

        return self::compare($version, $token) === 0;
    }
}
