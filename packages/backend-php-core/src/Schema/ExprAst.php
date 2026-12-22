<?php

declare(strict_types=1);

namespace PanelSuite\Core\Schema;

use InvalidArgumentException;

/**
 * Safe bounded declarative expression AST (ADR-0001 / PRD §5).
 * Zero eval() or arbitrary object property access.
 */
final class ExprAst
{
    public const int MAX_DEPTH = 8;

    /**
     * @param  array<string, mixed>  $ast
     * @param  array<string, mixed>  $state
     */
    public static function evaluate(array $ast, array $state, int $depth = 0): bool
    {
        if ($depth > self::MAX_DEPTH) {
            throw new InvalidArgumentException('Expression AST exceeds maximum nesting depth.');
        }

        $op = $ast['op'] ?? null;
        if (! is_string($op)) {
            throw new InvalidArgumentException('Expression AST node missing string op.');
        }

        return match ($op) {
            'and' => array_all($ast['args'] ?? [], static fn (array $child): bool => self::evaluate($child, $state, $depth + 1)),
            'or' => array_any($ast['args'] ?? [], static fn (array $child): bool => self::evaluate($child, $state, $depth + 1)),
            'not' => ! self::evaluate($ast['arg'] ?? [], $state, $depth + 1),
            'eq' => ($state[(string) ($ast['field'] ?? '')] ?? null) === ($ast['value'] ?? null),
            'neq' => ($state[(string) ($ast['field'] ?? '')] ?? null) !== ($ast['value'] ?? null),
            'in' => in_array($state[(string) ($ast['field'] ?? '')] ?? null, is_array($ast['values'] ?? null) ? $ast['values'] : [], true),
            'filled' => self::isFilled($state[(string) ($ast['field'] ?? '')] ?? null),
            'blank' => ! self::isFilled($state[(string) ($ast['field'] ?? '')] ?? null),
            default => throw new InvalidArgumentException("Unsupported ExprAst operator: {$op}"),
        };
    }

    private static function isFilled(mixed $value): bool
    {
        if ($value === null || $value === '' || $value === []) {
            return false;
        }

        return true;
    }
}
