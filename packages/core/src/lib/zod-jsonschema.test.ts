import { describe, test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';
import * as z from 'zod';

import { ZodEvaluator } from '@sdk-it/core';

function getNonNullBranch(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const anyOf = schema.anyOf;
  assert.ok(Array.isArray(anyOf), 'expected schema.anyOf to be an array');
  const nonNullBranch = anyOf
    .filter(
      (candidate): candidate is Record<string, unknown> =>
        typeof candidate === 'object' && candidate !== null,
    )
    .find((candidate) => 'type' in candidate && candidate.type !== 'null');
  assert.ok(nonNullBranch, 'expected a branch that is not null');
  return nonNullBranch;
}

describe('ZodEvaluator.evaluate', () => {
  test('preserves wrapped coerce metadata for supported primitive schemas', async (t) => {
    const cases = [
      {
        name: 'number',
        source:
          'z.coerce.number().int().positive().default(1).nullish().transform((v) => v ?? 1)',
        expected: {
          type: 'integer',
          exclusiveMinimum: 0,
          maximum: Number.MAX_SAFE_INTEGER,
          default: 1,
          'x-zod-type': 'coerce-number',
        },
      },
      {
        name: 'date',
        source:
          'z.coerce.date().default(new Date(0)).nullish().transform((v) => v ?? new Date(0))',
        expected: {
          type: 'string',
          format: 'date-time',
          default: '1970-01-01T00:00:00.000Z',
          'x-zod-type': 'coerce-date',
        },
      },
      {
        name: 'bigint',
        source:
          'z.coerce.bigint().default(1n).nullish().transform((v) => v ?? 1n)',
        expected: {
          type: 'integer',
          format: 'int64',
          default: 1,
          'x-zod-type': 'coerce-bigint',
        },
      },
      {
        name: 'boolean',
        source:
          'z.coerce.boolean().default(false).nullish().transform((v) => v ?? false)',
        expected: {
          type: 'boolean',
          default: false,
          'x-zod-type': 'coerce-boolean',
        },
      },
      {
        name: 'string',
        source:
          'z.coerce.string().trim().default("x").nullish().transform((v) => v ?? "x")',
        expected: {
          type: 'string',
          default: 'x',
          'x-zod-type': 'coerce-string',
        },
      },
    ] as const;

    await test.each(cases, (testCase) =>
      t.test(testCase.name, async () => {
        using evaluator = new ZodEvaluator({ conditions: [] });
        const { optional, schema } = await evaluator.evaluate(testCase.source);
        assert.equal(optional, true, `${testCase.name} should be optional`);
        assert.deepStrictEqual(
          getNonNullBranch(schema),
          testCase.expected,
          `${testCase.name} should preserve its non-null branch metadata`,
        );
      }),
    );
  });

  test('preserves .describe() through ZodOptional override for all coerce types with .nullish()', async (t) => {
    const cases = [
      {
        name: 'coerce-number',
        source: 'z.coerce.number().nullish().describe("num desc")',
        desc: 'num desc',
      },
      {
        name: 'coerce-string',
        source: 'z.coerce.string().nullish().describe("str desc")',
        desc: 'str desc',
      },
      {
        name: 'coerce-boolean',
        source: 'z.coerce.boolean().nullish().describe("bool desc")',
        desc: 'bool desc',
      },
      {
        name: 'coerce-bigint',
        source: 'z.coerce.bigint().nullish().describe("bigint desc")',
        desc: 'bigint desc',
      },
      {
        name: 'coerce-date',
        source: 'z.coerce.date().nullish().describe("date desc")',
        desc: 'date desc',
      },
    ] as const;

    await test.each(cases, ({ name, source, desc }) =>
      t.test(name, async () => {
        using evaluator = new ZodEvaluator({ conditions: [] });
        const { optional, schema } = await evaluator.evaluate(source);
        assert.equal(optional, true, `${name} should be optional`);
        assert.equal(
          schema.description,
          desc,
          `${name}: description should be preserved at the top level`,
        );
      }),
    );
  });

  test('preserves .describe() on required schemas (no optional/nullable wrapper)', async (t) => {
    const cases = [
      {
        name: 'z.date()',
        source: 'z.date().describe("a date")',
        desc: 'a date',
        type: 'string',
        extra: { format: 'date-time', 'x-zod-type': 'date' },
      },
      {
        name: 'z.coerce.date()',
        source: 'z.coerce.date().describe("coerced date")',
        desc: 'coerced date',
        type: 'string',
        extra: { format: 'date-time', 'x-zod-type': 'coerce-date' },
      },
      {
        name: 'z.string()',
        source: 'z.string().describe("a string")',
        desc: 'a string',
        type: 'string',
        extra: {},
      },
      {
        name: 'z.number()',
        source: 'z.number().describe("a number")',
        desc: 'a number',
        type: 'number',
        extra: {},
      },
      {
        name: 'z.boolean()',
        source: 'z.boolean().describe("a bool")',
        desc: 'a bool',
        type: 'boolean',
        extra: {},
      },
    ] as const;

    await test.each(cases, ({ name, source, desc, type, extra }) =>
      t.test(name, async () => {
        using evaluator = new ZodEvaluator({ conditions: [] });
        const { optional, schema } = await evaluator.evaluate(source);
        assert.equal(optional, false, `${name} should not be optional`);
        assert.equal(
          schema.description,
          desc,
          `${name}: description should be preserved`,
        );
        assert.equal(schema.type, type, `${name}: type should match`);
        for (const [k, v] of Object.entries(extra)) {
          assert.equal(schema[k], v, `${name}: ${k} should be ${v}`);
        }
      }),
    );
  });

  test('preserves .describe() on z.number().optional()', async () => {
    using evaluator = new ZodEvaluator({ conditions: [] });
    const { optional, schema } = await evaluator.evaluate(
      'z.number().optional().describe("opt num")',
    );

    assert.equal(optional, true);
    assert.equal(schema.description, 'opt num');
    assert.equal(schema.type, 'number');
  });

  test('preserves .describe() on compound types with .nullish()', async (t) => {
    const cases = [
      {
        name: 'object',
        source: 'z.object({ a: z.string() }).nullish().describe("obj desc")',
        desc: 'obj desc',
      },
      {
        name: 'array',
        source: 'z.array(z.string()).nullish().describe("arr desc")',
        desc: 'arr desc',
      },
      {
        name: 'enum',
        source: 'z.enum(["a","b"]).nullish().describe("enum desc")',
        desc: 'enum desc',
      },
    ] as const;

    await test.each(cases, ({ name, source, desc }) =>
      t.test(name, async () => {
        using evaluator = new ZodEvaluator({ conditions: [] });
        const { optional, schema } = await evaluator.evaluate(source);
        assert.equal(optional, true, `${name} should be optional`);
        assert.equal(
          schema.description,
          desc,
          `${name}: description should be preserved at the top level`,
        );
      }),
    );
  });

  test("z.instanceof(File) and z.instanceof(Blob) write z.file()'s schema", async (t) => {
    const cases = [
      'z.instanceof(File)',
      'z.instanceof(Blob)',
      'z.instanceof(globalThis.File)',
    ];

    await test.each(cases, (source) =>
      t.test(source, async () => {
        using evaluator = new ZodEvaluator({ conditions: [] });
        const { schema } = await evaluator.evaluate(source);
        assert.deepStrictEqual(schema, {
          type: 'string',
          format: 'binary',
          contentEncoding: 'binary',
        });
      }),
    );
  });

  test('z.custom<File>() is an empty schema: its generic is a type only', async () => {
    using evaluator = new ZodEvaluator({ conditions: [] });
    const { schema } = await evaluator.evaluate('z.custom<File>()');
    assert.deepStrictEqual(schema, {});
  });

  test('an against that names z.instanceof(File) in a string keeps the string', async () => {
    using evaluator = new ZodEvaluator({ conditions: [] });
    const { schema } = await evaluator.evaluate(
      "z.literal('z.instanceof(File)')",
    );
    assert.deepStrictEqual(schema, {
      type: 'string',
      const: 'z.instanceof(File)',
    });
  });

  test('a primitive pipeline writes both of its sides as an allOf', async () => {
    using evaluator = new ZodEvaluator({ conditions: [] });
    const { optional, schema } = await evaluator.evaluate(
      'z.coerce.number().int().default(1).pipe(z.number().min(0)).nullish()',
    );

    assert.equal(optional, true);
    assert.deepStrictEqual(schema.anyOf, [
      {
        allOf: [
          {
            default: 1,
            type: 'integer',
            minimum: Number.MIN_SAFE_INTEGER,
            maximum: Number.MAX_SAFE_INTEGER,
            'x-zod-type': 'coerce-number',
          },
          { type: 'number', minimum: 0 },
        ],
      },
      { type: 'null' },
    ]);
  });
});

describe('bigint spec mapping', () => {
  test('z.int64() claims format int64 without restating implied bounds', async () => {
    using evaluator = new ZodEvaluator({ conditions: [] });
    const { schema } = await evaluator.evaluate('z.int64()');
    assert.deepStrictEqual(schema, { type: 'integer', format: 'int64' });
  });

  test('z.uint64() claims format uint64 without restating implied bounds', async () => {
    using evaluator = new ZodEvaluator({ conditions: [] });
    const { schema } = await evaluator.evaluate('z.uint64()');
    assert.deepStrictEqual(schema, { type: 'integer', format: 'uint64' });
  });

  test('bare z.bigint() is interpreted as int64 — sdk-it has no unbounded integer concept', async () => {
    using evaluator = new ZodEvaluator({ conditions: [] });
    const { schema } = await evaluator.evaluate('z.bigint()');
    assert.deepStrictEqual(schema, { type: 'integer', format: 'int64' });
  });

  test('z.coerce.bigint() claims int64 alongside the coerce marker', async () => {
    using evaluator = new ZodEvaluator({ conditions: [] });
    const { schema } = await evaluator.evaluate('z.coerce.bigint()');
    assert.deepStrictEqual(schema, {
      type: 'integer',
      format: 'int64',
      'x-zod-type': 'coerce-bigint',
    });
  });

  test('int64 defaults land in the spec as plain numbers', async () => {
    using evaluator = new ZodEvaluator({ conditions: [] });
    const { schema } = await evaluator.evaluate('z.int64().default(42n)');
    assert.equal(schema.default, 42);
    assert.equal(schema.format, 'int64');
  });

  test('bigints inside a default land in the spec as plain numbers', async () => {
    using evaluator = new ZodEvaluator({ conditions: [] });
    const { schema } = await evaluator.evaluate(
      'z.array(z.int64()).default([1n, 2n])',
    );
    assert.deepStrictEqual(schema.default, [1, 2]);
  });

  describe('input optionality', () => {
    test('a root .default() marks the input optional', async () => {
      using evaluator = new ZodEvaluator({ conditions: [] });
      const { optional, schema } = await evaluator.evaluate(
        "z.enum(['asc', 'desc']).default('desc')",
      );
      assert.equal(optional, true);
      assert.equal(schema.default, 'desc');
    });

    test('a root .prefault() marks the input optional', async () => {
      using evaluator = new ZodEvaluator({ conditions: [] });
      const { optional } = await evaluator.evaluate("z.string().prefault('x')");
      assert.equal(optional, true);
    });

    test('a root .catch() marks the input optional', async () => {
      using evaluator = new ZodEvaluator({ conditions: [] });
      const { optional } = await evaluator.evaluate("z.string().catch('x')");
      assert.equal(optional, true);
    });

    test('.nonoptional() over an optional schema marks the input required', async () => {
      using evaluator = new ZodEvaluator({ conditions: [] });
      const { optional } = await evaluator.evaluate(
        'z.string().optional().nonoptional()',
      );
      assert.equal(optional, false);
    });

    test('a nested .default() inside an array element does not mark the root optional', async () => {
      using evaluator = new ZodEvaluator({ conditions: [] });
      const { optional } = await evaluator.evaluate(
        'z.array(z.object({ equipment: z.array(z.string()).default([]) }))',
      );
      assert.equal(optional, false);
    });
  });

  describe('pipes', () => {
    test('z.stringbool() renders its string input', async () => {
      using evaluator = new ZodEvaluator({ conditions: [] });
      const { schema } = await evaluator.evaluate('z.stringbool()');
      assert.deepStrictEqual(schema, { type: 'string' });
    });

    test('a pipe into a conflicting primitive keeps the input side', async () => {
      using evaluator = new ZodEvaluator({ conditions: [] });
      const { schema } = await evaluator.evaluate(
        'z.string().pipe(z.coerce.number())',
      );
      assert.equal(schema.type, 'string');
      assert.equal(schema.allOf, undefined);
    });

    test('a pipe into a compatible primitive keeps the constraints of both sides', async () => {
      using evaluator = new ZodEvaluator({ conditions: [] });
      const { schema } = await evaluator.evaluate(
        'z.string().min(1).pipe(z.email())',
      );
      assert.deepStrictEqual(schema, {
        allOf: [
          { type: 'string', minLength: 1 },
          { type: 'string', format: 'email', pattern: z.regexes.email.source },
        ],
      });
    });
  });
});
