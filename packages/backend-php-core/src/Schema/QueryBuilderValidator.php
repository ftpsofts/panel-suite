<?php

declare(strict_types=1);

namespace PanelSuite\Core\Schema;

use PanelSuite\Core\Contracts\PersistenceCapabilities;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\ProtocolException;

/**
 * Validates recursive QueryBuilder filter AST against max depth, allowlisted columns, and adapter capabilities (PS-QBUILD-001, ADR-0004).
 */
final class QueryBuilderValidator
{
    public const int MAX_DEPTH = 5;

    public const int MAX_NODES = 25;

    /** @var list<string> */
    public const array ALLOWED_OPERATORS = [
        'equals', 'not_equals', 'contains', 'starts_with', 'ends_with',
        'gt', 'gte', 'lt', 'lte', 'in', 'is_true', 'is_false', 'before', 'after',
        'has', 'relation_count_gte',
    ];

    /**
     * @param  array<string, mixed>  $ast
     * @param  list<string>  $allowedConstraints
     */
    public static function assertValid(array $ast, array $allowedConstraints, PersistenceCapabilities $caps): void
    {
        $count = 0;
        self::walk($ast, $allowedConstraints, $caps, 0, $count);
    }

    /**
     * @param  array<string, mixed>  $node
     * @param  list<string>  $allowedConstraints
     */
    private static function walk(
        array $node,
        array $allowedConstraints,
        PersistenceCapabilities $caps,
        int $depth,
        int &$count,
    ): void {
        if ($depth > self::MAX_DEPTH) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'QueryBuilder AST exceeded maximum depth.');
        }

        if (isset($node['rules']) && is_array($node['rules'])) {
            $combinator = strtolower((string) ($node['combinator'] ?? 'and'));
            if (! in_array($combinator, ['and', 'or'], true)) {
                throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Unsupported QueryBuilder combinator: {$combinator}");
            }
            foreach ($node['rules'] as $child) {
                if (! is_array($child)) {
                    throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'Invalid QueryBuilder child node.');
                }
                self::walk($child, $allowedConstraints, $caps, $depth + 1, $count);
            }

            return;
        }

        $count++;
        if ($count > self::MAX_NODES) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'QueryBuilder AST exceeded maximum predicate count.');
        }

        $constraint = (string) ($node['constraint'] ?? '');
        $operator = (string) ($node['operator'] ?? '');

        if ($constraint === '' || ! in_array($constraint, $allowedConstraints, true)) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Unsupported QueryBuilder constraint: {$constraint}");
        }
        if (! in_array($operator, self::ALLOWED_OPERATORS, true)) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Unsupported QueryBuilder operator: {$operator}");
        }
        if (in_array($operator, ['has', 'relation_count_gte'], true)) {
            if (! $caps->supports('persistence.operations.nested_relation_predicates') || ! $caps->supports('persistence.operations.relation_aggregates')) {
                throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, "Relationship constraint '{$constraint}' requires relation_aggregates capability.");
            }
        }
    }
}
