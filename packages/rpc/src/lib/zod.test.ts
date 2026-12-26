import { describe, test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';
import { ZodObject } from 'zod';

import type { OpenAPIDocument } from '@sdk-it/core';
import { RuntimeZodConverter } from '@sdk-it/rpc';

const document: OpenAPIDocument = {
  openapi: '3.1.0',
  info: { title: 'test', version: '1.0.0' },
};

describe('RuntimeZodConverter', () => {
  const converter = new RuntimeZodConverter(document);

  test('coerce-string preserves string coercion', () => {
    const result = converter
      .handle({ type: 'string', 'x-zod-type': 'coerce-string' }, true)
      .safeParse(42);

    assert.equal(result.success, true);
    assert.equal(result.data, '42');
  });

  test('coerce-boolean preserves boolean coercion', () => {
    const result = converter
      .handle({ type: 'boolean', 'x-zod-type': 'coerce-boolean' }, true)
      .safeParse('true');

    assert.equal(result.success, true);
    assert.equal(result.data, true);
  });

  test('coerce-number preserves integer constraints, and a default does not fill an absent value', () => {
    const schema = converter.handle(
      {
        type: 'integer',
        minimum: 0,
        default: 1,
        'x-zod-type': 'coerce-number',
      },
      true,
    );

    const parsedString = schema.safeParse('5');
    assert.equal(parsedString.success, true);
    assert.equal(parsedString.data, 5);

    assert.equal(schema.safeParse(undefined).success, false);

    assert.equal(schema.safeParse('5.2').success, false);
  });

  test('anyOf with date-time string and null preserves datetime validation', () => {
    const schema = converter.handle(
      {
        anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }],
      },
      false,
    );

    // valid ISO datetime passes
    assert.equal(schema.safeParse('2024-01-01T00:00:00Z').success, true);

    // invalid datetime string fails (proves .datetime() is applied)
    assert.equal(schema.safeParse('not-a-date').success, false);

    // null passes
    assert.equal(schema.safeParse(null).success, true);

    // undefined passes (optional)
    assert.equal(schema.safeParse(undefined).success, true);
  });

  test('preserves description on $ref with sibling description', () => {
    const spec: OpenAPIDocument = {
      ...document,
      components: {
        schemas: {
          UserId: { type: 'string' },
        },
      },
    };
    const refConverter = new RuntimeZodConverter(spec);
    const schema = refConverter.handle(
      { $ref: '#/components/schemas/UserId', description: 'User identifier' },
      true,
    );
    assert.equal(schema.description, 'User identifier');
    assert.equal(schema.safeParse('abc').success, true);
  });

  test('preserves description on string schema', () => {
    const schema = converter.handle(
      { type: 'string', description: 'The user name' },
      true,
    );
    assert.equal(schema.description, 'The user name');
  });

  test('preserves description on object properties', () => {
    const schema = converter.handle(
      {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', description: 'The user name' },
          age: { type: 'integer', description: 'Age in years' },
        },
      },
      true,
    );

    assert.ok(schema instanceof ZodObject);
    const shape: Record<string, { description?: string | undefined }> =
      schema.shape;
    assert.equal(shape.name?.description, 'The user name');
    assert.equal(shape.age?.description, 'Age in years');
  });

  test('preserves description on enum schema', () => {
    const schema = converter.handle(
      {
        type: 'string',
        enum: ['asc', 'desc'],
        description: 'Sort direction',
      },
      true,
    );
    assert.equal(schema.description, 'Sort direction');
  });

  test('preserves description on anyOf schema', () => {
    const schema = converter.handle(
      {
        anyOf: [{ type: 'string' }, { type: 'number' }],
        description: 'A flexible value',
      },
      true,
    );
    assert.equal(schema.description, 'A flexible value');
  });

  test('preserves description on oneOf schema', () => {
    const schema = converter.handle(
      {
        oneOf: [{ type: 'string' }, { type: 'number' }],
        description: 'One of string or number',
      },
      true,
    );
    assert.equal(schema.description, 'One of string or number');
  });

  test('preserves description on allOf schema', () => {
    const schema = converter.handle(
      {
        allOf: [
          { type: 'object', properties: { a: { type: 'string' } } },
          { type: 'object', properties: { b: { type: 'number' } } },
        ],
        description: 'Combined object',
      },
      true,
    );
    assert.equal(schema.description, 'Combined object');
  });

  test('no description when omitted', () => {
    const schema = converter.handle({ type: 'string' }, true);
    assert.equal(schema.description, undefined);
  });

  test('schema with no type accepts any value (z.unknown fallback)', () => {
    const schema = converter.handle({}, true);
    assert.equal(schema.safeParse('hello').success, true);
    assert.equal(schema.safeParse(42).success, true);
    assert.equal(schema.safeParse(null).success, true);
    assert.equal(schema.safeParse({ a: 1 }).success, true);
  });

  void test.each(['true', 1] as const, (nullable) =>
    test(`a nullable that is the ${typeof nullable} ${nullable}, not the boolean true, refuses null`, () => {
      const definition = { type: 'string', nullable } as const;
      const schema = converter.handle(definition, true);

      assert.equal(schema.safeParse(null).success, false);
      assert.equal(schema.parse('text'), 'text');
    }),
  );

  test('contentEncoding binary accepts Blob values', () => {
    const schema = converter.handle(
      { type: 'string', contentEncoding: 'binary' },
      true,
    );
    const blob = new Blob(['hello'], { type: 'text/plain' });
    assert.equal(schema.safeParse(blob).success, true);
  });

  void test.each(['byte', 'binary'] as const, (format) =>
    test(`format ${format} accepts Blob values`, () => {
      const schema = converter.handle({ type: 'string', format }, true);
      const blob = new Blob(['hello'], { type: 'text/plain' });
      assert.equal(
        schema.safeParse(blob).success,
        true,
        `format ${format} should accept Blob`,
      );
    }),
  );
});

describe('RuntimeZodConverter 64-bit integers', () => {
  const converter = new RuntimeZodConverter(document);

  // int64/uint64 stop being special: an integer on the wire is a plain
  // number, a string on the wire is a plain string. No bigint.
  test('integer int64 is a plain integer schema', () => {
    const schema = converter.handle({ type: 'integer', format: 'int64' }, true);

    assert.equal(schema.safeParse(5).success, true);
    assert.equal(schema.safeParse(5.5).success, false);
    assert.equal(schema.safeParse('5').success, false);
  });

  test('integer uint64 is a plain integer schema', () => {
    const schema = converter.handle(
      { type: 'integer', format: 'uint64' },
      true,
    );

    assert.equal(schema.safeParse(5).success, true);
    assert.equal(schema.safeParse('5').success, false);
  });

  test('string-encoded int64 is a plain string schema', () => {
    const schema = converter.handle({ type: 'string', format: 'int64' }, true);

    assert.equal(schema.safeParse('9007199254740993').success, true);
    assert.equal(schema.safeParse(5).success, false);
  });
});

describe('RuntimeZodConverter array limits', () => {
  const converter = new RuntimeZodConverter(document);

  test('minItems alone sets the shortest array', () => {
    const schema = converter.handle(
      { type: 'array', items: { type: 'string' }, minItems: 1 },
      true,
    );

    assert.equal(schema.safeParse([]).success, false);
    assert.deepEqual(schema.parse(['a']), ['a']);
    assert.deepEqual(schema.parse(['a', 'b', 'c']), ['a', 'b', 'c']);
  });

  test('maxItems alone sets the longest array', () => {
    const schema = converter.handle(
      { type: 'array', items: { type: 'string' }, maxItems: 2 },
      true,
    );

    assert.equal(schema.safeParse(['a', 'b', 'c']).success, false);
    assert.deepEqual(schema.parse(['a', 'b']), ['a', 'b']);
    assert.deepEqual(schema.parse([]), []);
  });

  test('an array without items keeps its length limits', () => {
    const schema = converter.handle(
      { type: 'array', minItems: 1, maxItems: 2 },
      true,
    );

    assert.equal(schema.safeParse([]).success, false);
    assert.equal(schema.safeParse([1, 2, 3]).success, false);
    assert.deepEqual(schema.parse([1]), [1]);
  });

  test('a required array with a default is not filled when absent and keeps its length limits', () => {
    const schema = converter.handle(
      { type: 'array', items: { type: 'string' }, minItems: 1, default: ['x'] },
      true,
    );

    assert.equal(schema.safeParse(undefined).success, false);
    assert.equal(schema.safeParse([]).success, false);
  });
});

describe('RuntimeZodConverter string limits', () => {
  const converter = new RuntimeZodConverter(document);

  test('minLength and maxLength bound the string length', () => {
    const schema = converter.handle(
      { type: 'string', minLength: 2, maxLength: 4 },
      true,
    );

    assert.equal(schema.safeParse('a').success, false);
    assert.equal(schema.safeParse('abcde').success, false);
    assert.equal(schema.parse('abcd'), 'abcd');
  });

  test('a pattern matches anywhere in the string, as JSON Schema patterns are not anchored', () => {
    const schema = converter.handle({ type: 'string', pattern: 'b/c' }, true);

    assert.equal(schema.parse('ab/cd'), 'ab/cd');
    assert.equal(schema.safeParse('abcd').success, false);
  });

  test('a pattern matches code points, as JSON Schema patterns have the u flag', () => {
    const schema = converter.handle({ type: 'string', pattern: '^.$' }, true);

    assert.equal(schema.parse('😀'), '😀');
  });

  test('a pattern with a range of supplementary characters refuses a character in the range', () => {
    const schema = converter.handle(
      { type: 'string', pattern: '^[^\u{E0000}-\u{E007F}]*$' },
      true,
    );

    assert.equal(schema.parse('plain text'), 'plain text');
    assert.equal(schema.safeParse('a\u{E0041}b').success, false);
  });

  test('a surrogate escape names a lone surrogate code point, not half of a character', () => {
    const schema = converter.handle(
      {
        type: 'string',
        pattern: '^(?:[^\\uDB40]|\\uDB40(?![\\uDC00-\\uDC7F]))*$',
      },
      true,
    );

    assert.equal(schema.parse('a\u{E0041}b'), 'a\u{E0041}b');
  });

  test('limits apply to a string format', () => {
    const schema = converter.handle(
      { type: 'string', format: 'email', maxLength: 8 },
      true,
    );

    assert.equal(schema.parse('a@b.co'), 'a@b.co');
    assert.equal(schema.safeParse('ada@example.com').success, false);
  });

  test('limits apply to a coerced string after coercion', () => {
    const schema = converter.handle(
      {
        type: 'string',
        format: 'email',
        minLength: 7,
        'x-zod-type': 'coerce-string',
      },
      true,
    );

    assert.equal(schema.parse({ toString: () => 'a@b.com' }), 'a@b.com');
    assert.equal(schema.safeParse({ toString: () => 'a@b.co' }).success, false);
  });

  test('oneOf tells two string branches apart by their limits', () => {
    const schema = converter.handle(
      { oneOf: [{ type: 'string' }, { type: 'string', minLength: 2 }] },
      true,
    );

    assert.equal(schema.parse('a'), 'a');
    assert.equal(schema.safeParse('ab').success, false);
  });
});
