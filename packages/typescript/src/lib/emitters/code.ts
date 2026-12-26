import { types } from 'node:util';

import { propertyKey } from './literal.ts';

/** TypeScript source: `toSource` prints it as written, and every other value as a literal. */
export class Code {
  readonly text: string;

  constructor(text: string) {
    this.text = text;
  }
}

/** Whether `value` is an object with members to read: no array, and no `Code`. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Code)
  );
}

/**
 * `value` as a TypeScript expression. A value without a `Code` in it is written
 * as `JSON.stringify` writes it with two spaces, a `Date` as its ISO text for
 * example.
 */
export function toSource(value: unknown): string {
  return serialize(value, '', '') ?? 'undefined';
}

/** The value of the member `key`, or undefined when `JSON.stringify` has no text for it. */
function serialize(
  value: unknown,
  key: string,
  indent: string,
): string | undefined {
  const data = toData(value, key);
  if (data instanceof Code) {
    return data.text;
  }
  const inner = `${indent}  `;
  const members = (open: string, entries: string[], close: string) =>
    entries.length === 0
      ? `${open}${close}`
      : `${open}\n${entries.map((entry) => `${inner}${entry}`).join(',\n')}\n${indent}${close}`;
  if (Array.isArray(data)) {
    return members(
      '[',
      // Array.from also visits the holes of a sparse array, which map skips.
      Array.from(
        data,
        (item, index) => serialize(item, String(index), inner) ?? 'null',
      ),
      ']',
    );
  }
  if (
    isRecord(data) &&
    !types.isBoxedPrimitive(data) &&
    !JSON.isRawJSON(data)
  ) {
    return members(
      '{',
      Object.entries(data).flatMap(([name, item]) => {
        const text = serialize(item, name, inner);
        return text === undefined
          ? []
          : [`${propertyKey(name, JSON.stringify)}: ${text}`];
      }),
      '}',
    );
  }
  return JSON.stringify(data);
}

/** What the `toJSON` method of `value` returns, or `value` when it has none. */
function toData(value: unknown, key: string): unknown {
  const method: unknown =
    (typeof value === 'object' && value !== null) || typeof value === 'function'
      ? Reflect.get(value, 'toJSON')
      : undefined;
  return typeof method === 'function'
    ? Reflect.apply(method, value, [key])
    : value;
}
