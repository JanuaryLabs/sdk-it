/**
 * `text` as a TypeScript string literal in single quotes: `JSON.stringify`
 * writes the same text in double quotes. No text of the document reaches
 * generated code between quotes or backticks written by hand.
 */
export function stringLiteral(text: string): string {
  const escaped = JSON.stringify(text)
    .slice(1, -1)
    .replaceAll('\\"', '"')
    .replaceAll("'", "\\'");
  return `'${escaped}'`;
}

/** `name`, written by `literal`, as a property key of an object literal, where a quoted `__proto__` would set the prototype instead. */
export function propertyKey(
  name: string,
  literal: (text: string) => string = stringLiteral,
): string {
  const key = literal(name);
  return name === '__proto__' ? `[${key}]` : key;
}
