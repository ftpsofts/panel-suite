<?php

declare(strict_types=1);

namespace PanelSuite\Core\Schema;

/**
 * Canonical deterministic node ID addressing and escaping (ADR-0001).
 * Format: <root_scope>/<definition_segment>[#<opaque_item_id>]...
 */
final class NodeId
{
    public static function sanitizeSegment(string $segment): string
    {
        // Strip unsafe HTML/JS characters and control characters first, then percent-escape delimiters
        $cleaned = preg_replace('/[<>"\'`\x00-\x1F\x7F]/', '', $segment) ?? '';

        return strtr($cleaned, [
            '%' => '%25',
            '/' => '%2F',
            '#' => '%23',
        ]);
    }

    /**
     * @param  list<array{segment: string, item_id?: string}>  $segments
     */
    public static function build(string $rootScope, array $segments): string
    {
        $parts = [self::sanitizeSegment($rootScope)];
        foreach ($segments as $seg) {
            $token = self::sanitizeSegment($seg['segment']);
            if (isset($seg['item_id']) && $seg['item_id'] !== '') {
                $token .= '#' . self::sanitizeSegment($seg['item_id']);
            }
            $parts[] = $token;
        }

        return implode('/', $parts);
    }

    public static function field(string $rootScope, string $fieldName): string
    {
        return self::build($rootScope, [['segment' => $fieldName]]);
    }

    public static function extractFieldName(string $nodeId): string
    {
        $parts = explode('/', $nodeId);
        $last = $parts[count($parts) - 1];
        $hashPos = strpos($last, '#');
        $raw = $hashPos === false ? $last : substr($last, 0, $hashPos);

        return strtr($raw, ['%2F' => '/', '%23' => '#', '%25' => '%']);
    }
}
