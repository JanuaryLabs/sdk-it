import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { analysisWorkspace, analyzedDocument } from '@sdk-it/testing';

// `__proto__` is a name JSON can carry like any other, but assigning it on a
// plain object sets the object's prototype, so the name is in no document.

void test.each(
  [
    ['payload.body.__proto__', 'z.string()', ['__proto__', 'name']],
    [`payload.body['__proto__']`, 'z.string().optional()', ['name']],
  ] as const,
  ([select, against, required]) =>
    test(`the body field ${select} against ${against} is documented beside another`, async () => {
      // Arrange
      const route = `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/** @openapi addThing */
app.post('/things', validate((payload) => ({
  x: { select: ${select}, against: ${against} },
  name: { select: payload.body.name, against: z.string() },
})), (c) => c.json({ ok: true }));
`;

      // Act
      const document = await analyzedDocument(
        { 'route.ts': route },
        (project) => analyze(project, { responseAnalyzer }),
      );

      // Assert
      const body = document.requestBody('POST /things');
      assert.deepStrictEqual(document.propertyNames(body), [
        '__proto__',
        'name',
      ]);
      assert.deepStrictEqual(document.property(body, '__proto__'), {
        type: 'string',
      });
      assert.deepStrictEqual(document.inline(body).required, required);
    }),
);

test('a validator that selects the whole body beside the body field __proto__ fails analysis', async () => {
  // Arrange
  await using workspace = await analysisWorkspace('proto-names-', {
    'route.ts': `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/** @openapi addThing */
app.post('/things', validate((payload) => ({
  whole: { select: payload.body, against: z.object({ a: z.string() }) },
  x: { select: payload.body.__proto__, against: z.string() },
})), (c) => c.json({ ok: true }));
`,
  });
  using project = openAnalysisProject(workspace.tsconfig);

  // Act
  const analysis = analyze(project, { responseAnalyzer });

  // Assert
  await assert.rejects(analysis, {
    message:
      'POST /things selects both payload.body and body fields; select one or the other.',
  });
});

test('a default of a body field keeps its member __proto__', async () => {
  // Arrange
  const route = `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/** @openapi addThing */
app.post('/things', validate((payload) => ({
  labels: {
    select: payload.body.labels,
    against: z.record(z.string(), z.string()).default({ ['__proto__']: 'x', a: 'b' }),
  },
})), (c) => c.json({ ok: true }));
`;

  // Act
  const document = await analyzedDocument({ 'route.ts': route }, (project) =>
    analyze(project, { responseAnalyzer }),
  );

  // Assert
  const labels = document.property(
    document.requestBody('POST /things'),
    'labels',
  );
  assert.deepStrictEqual(document.inline(labels).default, {
    ['__proto__']: 'x',
    a: 'b',
  });
});

void test.each(
  [
    ['an object literal', ``, `{ ['__proto__']: text, a: text }`],
    [
      'a spread of an object literal',
      ``,
      `{ ...{ ['__proto__']: text }, a: text }`,
    ],
    ['a variable', `const value = { ['__proto__']: text, a: text };`, `value`],
    [
      'an interface',
      `interface Thing { __proto__: string; a: string }
declare const thing: Thing;`,
      `thing`,
    ],
    [
      'a class instance',
      `class Thing { ['__proto__'] = text; a = text; }`,
      `new Thing()`,
    ],
  ] as const,
  ([title, declarations, body]) =>
    test(`a response that is ${title} documents its property __proto__`, async () => {
      // Arrange
      const route = `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();
declare const text: string;
${declarations}

/** @openapi readThing */
app.get('/thing', validate(() => ({})), (c) => c.json(${body}));
`;

      // Act
      const document = await analyzedDocument(
        { 'route.ts': route },
        (project) => analyze(project, { responseAnalyzer }),
      );

      // Assert
      const thing = document.resolve(document.body('GET /thing', 200));
      assert.deepStrictEqual(document.propertyNames(thing), ['__proto__', 'a']);
      assert.deepStrictEqual(document.property(thing, '__proto__'), {
        type: 'string',
      });
      assert.deepStrictEqual(thing.required, ['__proto__', 'a']);
    }),
);

void test.each(['__proto__', 'constructor'] as const, (path) =>
  test(`a route whose path is ${path} is in the document`, async () => {
    // Arrange
    await using workspace = await analysisWorkspace('proto-names-', {
      'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/** @openapi readThing */
app.get('${path}', validate(() => ({})), (c) => c.json({ ok: true }));
`,
    });
    using project = openAnalysisProject(workspace.tsconfig);

    // Act
    const { paths } = await analyze(project, { responseAnalyzer });

    // Assert
    assert.deepStrictEqual(
      Object.entries(paths).map(([key, item]) => [key, Object.keys(item)]),
      [[path, ['get']]],
    );
  }),
);

test('a second body of one status is documented when its content type is __proto__', async () => {
  // Arrange
  const route = `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/** @openapi readThing */
app.get('/thing', validate(() => ({})), (c) => {
  if (c.req.header('x')) {
    return c.text('one');
  }
  return c.body('two', 200, { 'Content-Type': '__proto__' });
});
`;

  // Act
  const document = await analyzedDocument({ 'route.ts': route }, (project) =>
    analyze(project, { responseAnalyzer }),
  );

  // Assert
  const { content } = document.response('GET /thing', 200);
  assert.deepStrictEqual(Object.keys(content ?? {}), [
    'text/plain',
    '__proto__',
  ]);
});
