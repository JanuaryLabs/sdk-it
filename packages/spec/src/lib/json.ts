export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const blanks: readonly unknown[] = [undefined, null, '', 0, false];

/**
 * Whether a document gives nothing for a field, such as a text, a type or
 * `additionalProperties`. The openapi3-ts types name only the missing key, but
 * YAML reads a key with nothing behind it, such as `description:`, as null.
 */
export function isBlank(
  value: unknown,
): value is undefined | null | '' | 0 | false {
  return blanks.includes(value);
}
