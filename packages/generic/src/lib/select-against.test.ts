import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { analysisWorkspace, analyzedDocument } from '@sdk-it/testing';

test('each payload source documents its field where the request carries it', async () => {
  // Arrange
  const route = `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/** @openapi updateItem */
app.put('/items/:id', validate('application/json', (payload) => ({
  itemId: { select: payload.params.id, against: z.uuid() },
  pageNumber: { select: payload.query.page, against: z.coerce.number().optional() },
  tags: { select: payload.queries.tag, against: z.array(z.string()) },
  token: { select: payload.headers['x-token'], against: z.string() },
  title: { select: payload.body[\`name\`], against: z.string() },
  remark: { select: payload.body.note, against: z.string().optional() },
})), (c) => c.json({ id: c.var.input.itemId }));
`;

  // Act
  const document = await analyzedDocument({ 'route.ts': route }, (project) =>
    analyze(project, { responseAnalyzer }),
  );

  // Assert
  const operation = document.operation('PUT /items/{id}');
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
      'selects the whole body twice',
      `first: { select: payload.body, against: z.object({ a: z.string() }) },
  second: { select: payload.body, against: z.object({ b: z.string() }) },`,
      'POST /things selects payload.body more than once.',
    ],
    [
      'selects the whole body beside a body field',
      `whole: { select: payload.body, against: z.object({ a: z.string() }) },
  name: { select: payload.body.name, against: z.string() },`,
      'POST /things selects both payload.body and body fields; select one or the other.',
    ],
  ] as const,
  ([title, fields, message]) =>
    test(`a validator that ${title} fails analysis`, async () => {
      // Arrange
      await using workspace = await analysisWorkspace('select-against-body-', {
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
      `a const whose type is one string literal`,
      `const NAME = 'x';`,
      `(payload) => ({ key: { select: payload.query[NAME], against: z.string() } })`,
    ],
    [
      `a source destructured from the selector parameter`,
      ``,
      `({ query }) => ({ key: { select: query.x, against: z.string() } })`,
    ],
    [
      `a source destructured under another name`,
      ``,
      `({ query: read }) => ({ key: { select: read['x'], against: z.string() } })`,
    ],
    [
      `a source destructured by a quoted name`,
      ``,
      `({ 'query': read }) => ({ key: { select: read.x, against: z.string() } })`,
    ],
    [
      `an against written before its select`,
      ``,
      `(payload) => ({ key: { against: z.string(), select: payload.query.x } })`,
    ],
    [
      `quoted property names`,
      ``,
      `(payload) => ({ key: { 'select': payload.query.x, 'against': z.string() } })`,
    ],
    [
      `parentheses and assertions`,
      ``,
      `(payload) => ({ key: ({ select: (<any>(payload!.query satisfies object).x!) as any, against: z.string() } as const) })`,
    ],
  ] as const,
  ([title, declarations, selector]) =>
    test(`a field read through ${title} documents its value`, async () => {
      // Arrange
      const route = `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();
${declarations}

/** @openapi listThings */
app.get('/things', validate(${selector}), (c) => c.json({ key: c.var.input.key }));
`;

      // Act
      const document = await analyzedDocument(
        { 'route.ts': route },
        (project) => analyze(project, { responseAnalyzer }),
      );

      // Assert
      assert.deepStrictEqual(document.operation('GET /things').parameters, [
        { in: 'query', name: 'x', required: true, schema: { type: 'string' } },
      ]);
    }),
);

void test.each(
  [
    [
      'the parameter',
      '(payload) => ({ all: { select: payload.body, against: z.object({ a: z.string() }) } })',
    ],
    [
      'a destructured body',
      '({ body }) => ({ all: { select: body, against: z.object({ a: z.string() }) } })',
    ],
    [
      'a renamed body',
      '({ body: b }) => ({ all: { select: b, against: z.object({ a: z.string() }) } })',
    ],
  ] as const,
  ([title, selector]) =>
    test(`the whole body selected through ${title} is the request body`, async () => {
      // Arrange
      const route = `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/** @openapi addThing */
app.post('/things', validate('application/json', ${selector}), (c) => c.json({ ok: true }));
`;

      // Act
      const document = await analyzedDocument(
        { 'route.ts': route },
        (project) => analyze(project, { responseAnalyzer }),
      );

      // Assert
      assert.deepStrictEqual(document.operation('POST /things').requestBody, {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: { a: { type: 'string' } },
              required: ['a'],
            },
          },
        },
      });
    }),
);

void test.each(
  [
    [
      `a name that is not one string literal`,
      `const names: string[] = ['x'];`,
      `(payload) => ({ x: { select: payload.query[names[0]], against: z.string() } })`,
      `x:`,
      `x`,
      `the name names[0] has the type string, not one string literal, so the document cannot name the value it reads. Write the name as a string literal, or a const whose type is one.`,
    ],
    [
      `a shorthand field`,
      `const x = 1;`,
      `(payload) => ({ x })`,
      `x }`,
      `x`,
      `the analysis reads only a field that is a property of the returned object. Write the field as \`name: { select: payload.<source>.<name>, against: <schema> }\`.`,
    ],
    [
      `a spread field`,
      `const more = {};`,
      `(payload) => ({ ...more })`,
      `...more`,
      `...more`,
      `the analysis reads only a field that is a property of the returned object. Write the field as \`name: { select: payload.<source>.<name>, against: <schema> }\`.`,
    ],
    [
      `a method field`,
      ``,
      `(payload) => ({ x() {} })`,
      `x() {}`,
      `x() {}`,
      `the analysis reads only a field that is a property of the returned object. Write the field as \`name: { select: payload.<source>.<name>, against: <schema> }\`.`,
    ],
    [
      `a schema alone`,
      ``,
      `(payload) => ({ x: z.string() })`,
      `x:`,
      `x`,
      `z.string() is not an object of exactly the two properties select and against. Write the field as \`name: { select: payload.<source>.<name>, against: <schema> }\`.`,
    ],
    [
      `a shorthand select and against`,
      `const select = 1; const against = z.string();`,
      `(payload) => ({ x: { select, against } })`,
      `x:`,
      `x`,
      `{ select, against } is not an object of exactly the two properties select and against. Write the field as \`name: { select: payload.<source>.<name>, against: <schema> }\`.`,
    ],
    [
      `a spread in its object`,
      `const parts = {};`,
      `(payload) => ({ x: { select: payload.query.x, ...parts } })`,
      `x:`,
      `x`,
      `{ select: payload.query.x, ...parts } is not an object of exactly the two properties select and against. Write the field as \`name: { select: payload.<source>.<name>, against: <schema> }\`.`,
    ],
    [
      `a method in its object`,
      ``,
      `(payload) => ({ x: { select: payload.query.x, against() {} } })`,
      `x:`,
      `x`,
      `{ select: payload.query.x, against() {} } is not an object of exactly the two properties select and against. Write the field as \`name: { select: payload.<source>.<name>, against: <schema> }\`.`,
    ],
    [
      `an extra property`,
      ``,
      `(payload) => ({ x: { select: payload.query.x, against: z.string(), note: 1 } })`,
      `x:`,
      `x`,
      `{ select: payload.query.x, against: z.string(), note: 1 } is not an object of exactly the two properties select and against. Write the field as \`name: { select: payload.<source>.<name>, against: <schema> }\`.`,
    ],
    [
      `no select`,
      ``,
      `(payload) => ({ x: { against: z.string() } })`,
      `x:`,
      `x`,
      `{ against: z.string() } is not an object of exactly the two properties select and against. Write the field as \`name: { select: payload.<source>.<name>, against: <schema> }\`.`,
    ],
    [
      `no against`,
      ``,
      `(payload) => ({ x: { select: payload.query.x } })`,
      `x:`,
      `x`,
      `{ select: payload.query.x } is not an object of exactly the two properties select and against. Write the field as \`name: { select: payload.<source>.<name>, against: <schema> }\`.`,
    ],
    [
      `a whole source other than the body`,
      ``,
      `(payload) => ({ x: { select: payload.query, against: z.string() } })`,
      `x:`,
      `x`,
      `payload.query selects the whole query source, and only the body is selected whole. Select one of its values: payload.query.<name>.`,
    ],
    [
      `an unknown source`,
      ``,
      `(payload) => ({ x: { select: payload.cookies.x, against: z.string() } })`,
      `x:`,
      `x`,
      `payload has no source cookies. Read params, query, queries, headers or body.`,
    ],
    [
      `an unknown destructured source`,
      ``,
      `({ cookies }) => ({ x: { select: cookies.x, against: z.string() } })`,
      `x:`,
      `x`,
      `payload has no source cookies. Read params, query, queries, headers or body.`,
    ],
    [
      `an unknown whole source`,
      ``,
      `(payload) => ({ x: { select: payload.cookies, against: z.string() } })`,
      `x:`,
      `x`,
      `payload has no source cookies. Read params, query, queries, headers or body.`,
    ],
    [
      `a select of another object`,
      `const other = { query: { x: 1 } };`,
      `(payload) => ({ x: { select: other.query.x, against: z.string() } })`,
      `x:`,
      `x`,
      `other.query.x is not a value of the selector's parameter. Select payload.<source>.<name>, payload.<source>['<name>'] or payload.body, on the parameter or on a source destructured from it (({ query }) => …).`,
    ],
    [
      `a select of another object named payload`,
      `const payload = { query: { x: 1 } };`,
      `() => ({ x: { select: payload.query.x, against: z.string() } })`,
      `x:`,
      `x`,
      `payload.query.x is not a value of the selector's parameter. Select payload.<source>.<name>, payload.<source>['<name>'] or payload.body, on the parameter or on a source destructured from it (({ query }) => …).`,
    ],
    [
      `a select of the rest of a destructured parameter`,
      ``,
      `({ ...query }) => ({ x: { select: query.x, against: z.string() } })`,
      `x:`,
      `x`,
      `query.x is not a value of the selector's parameter. Select payload.<source>.<name>, payload.<source>['<name>'] or payload.body, on the parameter or on a source destructured from it (({ query }) => …).`,
    ],
    [
      `a select below a named value`,
      ``,
      `(payload) => ({ x: { select: payload.body.user.name, against: z.string() } })`,
      `x:`,
      `x`,
      `payload.body.user.name is not a value of the selector's parameter. Select payload.<source>.<name>, payload.<source>['<name>'] or payload.body, on the parameter or on a source destructured from it (({ query }) => …).`,
    ],
    [
      `a select that is no property`,
      ``,
      `(payload) => ({ x: { select: 'x', against: z.string() } })`,
      `x:`,
      `x`,
      `'x' is not a value of the selector's parameter. Select payload.<source>.<name>, payload.<source>['<name>'] or payload.body, on the parameter or on a source destructured from it (({ query }) => …).`,
    ],
  ] as const,
  ([title, declarations, selector, start, input, reason]) =>
    test(`a field with ${title} fails analysis, naming the field and the fix`, async () => {
      // Arrange
      const route = `app.get('/things', validate(${selector}), (c) => c.json({ ok: true }));`;
      await using workspace = await analysisWorkspace('select-against-fail-', {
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
        message: `GET /things input ${input}: ${reason}\n  at ${workspace.path}/route.ts:9:${route.indexOf(start) + 1}`,
      });
    }),
);
