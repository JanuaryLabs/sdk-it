import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { analysisWorkspace } from '@sdk-it/testing';

test('each payload source documents its field where the request carries it', async () => {
  // Arrange
  await using workspace = await analysisWorkspace('field-builder-', {
    'route.ts': `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/** @openapi updateItem */
app.put('/items/:id', validate('application/json', (payload) => ({
  id: payload.params('id', z.uuid()),
  page: payload.query('page', z.coerce.number().optional()),
  tags: payload.queries('tag', z.array(z.string())),
  token: payload.headers('x-token', z.string()),
  name: payload.body(\`name\`, z.string()),
  note: payload.body('note', z.string().optional()),
})), (c) => c.json({ id: c.var.input.id }));
`,
  });
  using project = openAnalysisProject(workspace.tsconfig);

  // Act
  const { paths } = JSON.parse(
    JSON.stringify(await analyze(project, { responseAnalyzer })),
  );

  // Assert
  const operation = paths['/items/{id}'].put;
  assert.deepStrictEqual(operation.parameters, [
    {
      in: 'path',
      name: 'id',
      required: true,
      schema: {
        type: 'string',
        format: 'uuid',
        pattern:
          '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$',
      },
    },
    {
      in: 'query',
      name: 'page',
      required: false,
      schema: { 'x-zod-type': 'coerce-number', type: 'number' },
    },
    {
      in: 'query',
      name: 'tag',
      required: true,
      schema: { type: 'array', items: { type: 'string' } },
    },
    {
      in: 'header',
      name: 'x-token',
      required: true,
      schema: { type: 'string' },
    },
  ]);
  assert.deepStrictEqual(operation.requestBody, {
    required: true,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            note: { type: 'string' },
          },
          required: ['name'],
        },
      },
    },
  });
});

void test.each(
  [
    [
      'reads the whole body twice',
      `first: payload.body(z.object({ a: z.string() })),
  second: payload.body(z.object({ b: z.string() })),`,
      'POST /things reads payload.body(against) more than once.',
    ],
    [
      'reads the whole body beside a body field',
      `whole: payload.body(z.object({ a: z.string() })),
  name: payload.body('name', z.string()),`,
      'POST /things reads both payload.body(against) and body fields; read one or the other.',
    ],
  ] as const,
  ([title, fields, message]) =>
    test(`a validator that ${title} fails analysis`, async () => {
      // Arrange
      await using workspace = await analysisWorkspace('field-builder-body-', {
        'route.ts': `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/** @openapi addThing */
app.post('/things', validate('application/json', (payload) => ({
  ${fields}
})), (c) => c.json({ ok: true }));
`,
      });
      using project = openAnalysisProject(workspace.tsconfig);

      // Act
      const analysis = analyze(project, { responseAnalyzer });

      // Assert
      await assert.rejects(analysis, { message });
    }),
);

void test.each(
  [
    [
      'a const whose type is one string literal',
      `const NAME = 'x';`,
      '(payload) => ({ x: payload.query(NAME, z.string()) })',
    ],
    [
      'a method destructured from the selector parameter',
      '',
      "({ query }) => ({ x: query('x', z.string()) })",
    ],
    [
      'a method destructured under another name',
      '',
      "({ query: read }) => ({ x: read('x', z.string()) })",
    ],
  ] as const,
  ([title, declarations, selector]) =>
    test(`a field read through ${title} documents its value`, async () => {
      // Arrange
      await using workspace = await analysisWorkspace('field-builder-read-', {
        'route.ts': `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();
${declarations}

/** @openapi listThings */
app.get('/things', validate(${selector}), (c) => c.json({ x: c.var.input.x }));
`,
      });
      using project = openAnalysisProject(workspace.tsconfig);

      // Act
      const { paths } = JSON.parse(
        JSON.stringify(await analyze(project, { responseAnalyzer })),
      );

      // Assert
      assert.deepStrictEqual(paths['/things'].get.parameters, [
        { in: 'query', name: 'x', required: true, schema: { type: 'string' } },
      ]);
    }),
);

void test.each(
  [
    [
      'a name that is not one string literal',
      `const names: string[] = ['x'];`,
      '(payload) => ({ x: payload.query(names[0], z.string()) })',
      'the name names[0] has the type string, not one string literal, so the document cannot name the value it reads. Write the name as a string literal, or a const whose type is one.',
    ],
    [
      'a method of another object',
      `const other = { query: (name: string, against: z.ZodString) => against };`,
      "() => ({ x: other.query('x', z.string()) })",
      "other.query is not a method of the selector's parameter. Call it on the parameter (payload.query(…)) or on a method destructured from it (({ query }) => …).",
    ],
  ] as const,
  ([title, declarations, selector, reason]) =>
    test(`a field read through ${title} fails analysis, naming the field and the fix`, async () => {
      // Arrange
      const route = `app.get('/things', validate(${selector}), (c) => c.json({ ok: true }));`;
      await using workspace = await analysisWorkspace('field-builder-fail-', {
        'route.ts': `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();
${declarations}

/** @openapi listThings */
${route}
`,
      });
      using project = openAnalysisProject(workspace.tsconfig);

      // Act
      const analysis = analyze(project, { responseAnalyzer });

      // Assert
      await assert.rejects(analysis, {
        message: `GET /things input x: ${reason}\n  at ${workspace.path}/route.ts:9:${route.indexOf('x:') + 1}`,
      });
    }),
);
