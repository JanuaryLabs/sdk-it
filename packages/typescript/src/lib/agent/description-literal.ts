import { stringLiteral } from '../emitters/literal.ts';

/** The description of the tool that calls `endpoint`, as a string literal. Throws a TypeError when the document holds no string there, such as a `null` or an unquoted YAML number. */
export function descriptionLiteral(
  description: unknown,
  endpoint: string,
): string {
  if (typeof description !== 'string') {
    throw new TypeError(
      `The description or summary of ${endpoint} must be a string; got ${JSON.stringify(description)}`,
    );
  }
  return stringLiteral(description);
}
