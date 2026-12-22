<?php

declare(strict_types=1);

namespace PanelSuite\Core\Formatting;

use DateTimeImmutable;
use DateTimeZone;
use IntlDateFormatter;
use NumberFormatter;
use PanelSuite\Core\Contracts\RequestContext;

/**
 * Backend-owned canonical display formatting (PRD §4, PS-PROTO-002).
 */
final class DisplayFormatter
{
    /**
     * @return array<string, mixed>
     */
    public function formatValue(
        mixed $raw,
        string $kind,
        RequestContext $ctx,
        bool $masked = false,
        bool $rawAuthorized = true,
        ?int $precision = null,
    ): array {
        if ($masked && ! $rawAuthorized) {
            $str = is_scalar($raw) ? (string) $raw : '';
            $tail = strlen($str) > 3 ? substr($str, -3) : '***';

            return [
                'display' => '***-' . $tail,
                'masked' => true,
                'format_meta' => [
                    'locale' => $ctx->locale,
                    'timezone' => $ctx->timezone,
                    'kind' => 'text',
                ],
            ];
        }

        if ($raw === null) {
            return [
                'display' => '',
                'raw' => null,
                'format_meta' => [
                    'locale' => $ctx->locale,
                    'timezone' => $ctx->timezone,
                    'kind' => $kind,
                ],
            ];
        }

        $display = match ($kind) {
            'currency' => $this->formatCurrency((string) $raw, $ctx->locale, $ctx->currency, $precision ?? 2),
            'decimal' => $this->formatDecimal((string) $raw, $ctx->locale, $precision ?? 2),
            'date' => $this->formatDateOnly((string) $raw, $ctx->locale),
            'datetime' => $this->formatDateTime((string) $raw, $ctx->locale, $ctx->timezone),
            'boolean' => ((bool) $raw) ? 'Yes' : 'No',
            default => (string) $raw,
        };

        $out = [
            'display' => $display,
            'raw' => is_bool($raw) || is_int($raw) || is_float($raw) || is_string($raw) ? $raw : (string) $raw,
            'format_meta' => array_filter([
                'locale' => $ctx->locale,
                'timezone' => $ctx->timezone,
                'currency' => $kind === 'currency' ? $ctx->currency : null,
                'precision' => in_array($kind, ['currency', 'decimal'], true) ? ($precision ?? 2) : null,
                'kind' => $kind,
            ], static fn (mixed $v): bool => $v !== null),
        ];

        return $out;
    }

    private function formatCurrency(string $decimalStr, string $locale, string $currency, int $precision): string
    {
        $val = round((float) $decimalStr, $precision);
        if (abs($val) < (10 ** -$precision) / 2) {
            $val = 0.0;
        }
        $fmt = new NumberFormatter($locale, NumberFormatter::CURRENCY);
        $fmt->setAttribute(NumberFormatter::FRACTION_DIGITS, $precision);
        $res = $fmt->formatCurrency($val, $currency);

        return $res === false ? number_format($val, $precision) . ' ' . $currency : $res;
    }

    private function formatDecimal(string $decimalStr, string $locale, int $precision): string
    {
        $val = round((float) $decimalStr, $precision);
        if (abs($val) < (10 ** -$precision) / 2) {
            $val = 0.0;
        }
        $fmt = new NumberFormatter($locale, NumberFormatter::DECIMAL);
        $fmt->setAttribute(NumberFormatter::MIN_FRACTION_DIGITS, $precision);
        $fmt->setAttribute(NumberFormatter::MAX_FRACTION_DIGITS, $precision);
        $res = $fmt->format($val);

        return $res === false ? number_format($val, $precision) : $res;
    }

    /**
     * Date-only values NEVER undergo timezone conversion (PRD §4).
     */
    private function formatDateOnly(string $dateStr, string $locale): string
    {
        $dt = new DateTimeImmutable($dateStr . ' 00:00:00', new DateTimeZone('UTC'));
        $fmt = new IntlDateFormatter($locale, IntlDateFormatter::MEDIUM, IntlDateFormatter::NONE, 'UTC');
        $res = $fmt->format($dt);

        return $res === false ? $dateStr : $res;
    }

    private function formatDateTime(string $isoUtc, string $locale, string $timezone): string
    {
        $dt = (new DateTimeImmutable($isoUtc))->setTimezone(new DateTimeZone($timezone));
        $fmt = new IntlDateFormatter($locale, IntlDateFormatter::MEDIUM, IntlDateFormatter::LONG, $timezone);
        $res = $fmt->format($dt);

        return $res === false ? $dt->format(DateTimeImmutable::ATOM) : $res;
    }
}
