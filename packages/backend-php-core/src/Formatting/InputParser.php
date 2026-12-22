<?php

declare(strict_types=1);

namespace PanelSuite\Core\Formatting;

use NumberFormatter;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\ProtocolException;

/**
 * Parses localized user drafts into canonical decimal strings under explicit locale/precision rules (PRD §4).
 */
final class InputParser
{
    /** @var array<string, string> */
    private const array ARABIC_INDIC_DIGITS = [
        '٠' => '0', '١' => '1', '٢' => '2', '٣' => '3', '٤' => '4',
        '٥' => '5', '٦' => '6', '٧' => '7', '٨' => '8', '٩' => '9',
        '۰' => '0', '۱' => '1', '۲' => '2', '۳' => '3', '۴' => '4',
        '۵' => '5', '۶' => '6', '۷' => '7', '۸' => '8', '۹' => '9',
    ];

    public function parseDecimal(mixed $rawInput, RequestContext $ctx, int $precision = 2): ?string
    {
        if ($rawInput === null || $rawInput === '') {
            return null;
        }

        $str = trim((string) $rawInput);
        if ($str === '') {
            return null;
        }

        // Canonical ASCII decimal passed directly (e.g. from unedited raw state)
        if (preg_match('/^-?[0-9]+(?:\.[0-9]+)?$/', $str) === 1) {
            return $this->normalizeScale($str, $precision);
        }

        $fmt = new NumberFormatter($ctx->locale, NumberFormatter::DECIMAL);
        $decimalSep = $fmt->getSymbol(NumberFormatter::DECIMAL_SEPARATOR_SYMBOL) ?: '.';
        $groupingSep = $fmt->getSymbol(NumberFormatter::GROUPING_SEPARATOR_SYMBOL) ?: ',';

        // Normalize Arabic-Indic digits & Arabic thousands/decimal separators
        $normalized = strtr($str, self::ARABIC_INDIC_DIGITS);
        $normalized = str_replace(
            [$groupingSep, "\u{066C}", "\u{00A0}", "\u{202F}", ' '],
            '',
            $normalized,
        );
        $normalized = str_replace([$decimalSep, "\u{066B}"], '.', $normalized);
        $normalized = str_replace(["\u{2212}", "\u{061C}"], '-', $normalized);

        if (preg_match('/^-?[0-9]+(?:\.[0-9]+)?$/', $normalized) !== 1) {
            throw new ProtocolException(
                ErrorCode::VALIDATION_FAILED,
                "Invalid localized number '{$str}' for locale '{$ctx->locale}'.",
            );
        }

        return $this->normalizeScale($normalized, $precision);
    }

    private function normalizeScale(string $canonical, int $precision): string
    {
        $negative = str_starts_with($canonical, '-');
        $unsigned = $negative ? substr($canonical, 1) : $canonical;
        [$intPart, $fracPart] = array_pad(explode('.', $unsigned, 2), 2, '');
        $intPart = ltrim($intPart, '0');
        if ($intPart === '') {
            $intPart = '0';
        }
        $fracPart = str_pad(substr($fracPart, 0, $precision), $precision, '0');
        $result = $precision > 0 ? "{$intPart}.{$fracPart}" : $intPart;

        // Canonicalize -0.00 -> 0.00
        if (preg_match('/^0+(?:\.0+)?$/', $result) === 1) {
            return $result;
        }

        return ($negative ? '-' : '') . $result;
    }
}
