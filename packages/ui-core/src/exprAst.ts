import type { ExprAstNode } from './types.js';

const MAX_DEPTH = 8;

/**
 * Bounded declarative expression AST evaluator (zero eval / new Function, ADR-0001).
 */
export function evaluateExprAst(
  ast: ExprAstNode | null | undefined,
  stateByFieldName: Record<string, unknown>,
  depth = 0,
): boolean {
  if (!ast) {
    return true;
  }
  if (depth > MAX_DEPTH) {
    throw new Error('Expression AST exceeded maximum depth.');
  }

  switch (ast.op) {
    case 'and':
      return (ast.args ?? []).every((child) => evaluateExprAst(child, stateByFieldName, depth + 1));
    case 'or':
      return (ast.args ?? []).some((child) => evaluateExprAst(child, stateByFieldName, depth + 1));
    case 'not':
      return !evaluateExprAst(ast.arg, stateByFieldName, depth + 1);
    case 'eq':
      return (ast.field ? stateByFieldName[ast.field] : undefined) === ast.value;
    case 'neq':
      return (ast.field ? stateByFieldName[ast.field] : undefined) !== ast.value;
    case 'in': {
      const v = ast.field ? stateByFieldName[ast.field] : undefined;
      return Array.isArray(ast.values) && ast.values.includes(v);
    }
    case 'filled': {
      const v = ast.field ? stateByFieldName[ast.field] : undefined;
      return v !== null && v !== undefined && v !== '';
    }
    case 'blank': {
      const v = ast.field ? stateByFieldName[ast.field] : undefined;
      return v === null || v === undefined || v === '';
    }
    default:
      throw new Error(`Unsupported ExprAst operator: ${String((ast as { op: unknown }).op)}`);
  }
}
