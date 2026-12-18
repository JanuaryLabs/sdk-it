import type {
  AsExpression,
  Expression,
  Node,
  NonNullExpression,
  ParenthesizedExpression,
  SatisfiesExpression,
  TypeAssertion,
} from '@typescript/native/ast';
import {
  isAsExpression,
  isNonNullExpression,
  isParenthesizedExpression,
  isSatisfiesExpression,
  isTypeAssertion,
} from '@typescript/native/ast/is';

/**
 * TypeScript's `OuterExpressionKinds` (tsc/internal/ast/utilities.go) for the
 * kinds a source program holds; TypeScript keeps its own `skipOuterExpressions`
 * internal.
 */
export const OuterExpressionKinds = {
  /** `(x)`, 1 << 0 */
  Parentheses: 1,
  /** `x as T` and `<T>x`, 1 << 1 */
  TypeAssertions: 2,
  /** `x!`, 1 << 2 */
  NonNullAssertions: 4,
  /** `x satisfies T`, 1 << 5 */
  Satisfies: 32,
  /** TypeAssertions | NonNullAssertions | Satisfies */
  Assertions: 38,
  /** Parentheses | Assertions */
  All: 39,
} as const;

export type OuterExpression =
  | ParenthesizedExpression
  | AsExpression
  | TypeAssertion
  | NonNullExpression
  | SatisfiesExpression;

export function isOuterExpression(
  node: Node,
  kinds: number = OuterExpressionKinds.All,
): node is OuterExpression {
  if (isParenthesizedExpression(node)) {
    return (kinds & OuterExpressionKinds.Parentheses) !== 0;
  }
  if (isAsExpression(node) || isTypeAssertion(node)) {
    return (kinds & OuterExpressionKinds.TypeAssertions) !== 0;
  }
  if (isNonNullExpression(node)) {
    return (kinds & OuterExpressionKinds.NonNullAssertions) !== 0;
  }
  if (isSatisfiesExpression(node)) {
    return (kinds & OuterExpressionKinds.Satisfies) !== 0;
  }
  return false;
}

/** The expression `node` wraps, through every outer expression of `kinds`. */
export function skipOuterExpressions(
  node: Expression,
  kinds: number = OuterExpressionKinds.All,
): Expression {
  let expression = node;
  while (isOuterExpression(expression, kinds)) {
    expression = expression.expression;
  }
  return expression;
}
