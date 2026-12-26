import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze, responseAnalyzer } from '@sdk-it/generic';
import { responseAnalyzer as honoResponses } from '@sdk-it/hono';
import {
  type AnalyzedDocument,
  analysisWorkspace,
  analyzedDocument,
  typecheck,
} from '@sdk-it/testing';
import { generate } from '@sdk-it/typescript';

/** Analyzes `route.ts` with the analyzer `responses`. */
function documented(
  responses: typeof responseAnalyzer,
  route: string,
): Promise<AnalyzedDocument> {
  return analyzedDocument({ 'route.ts': route }, (project) =>
    analyze(project, { responseAnalyzer: responses }),
  );
}

test('a response returned inside a callback the Hono handler calls is not documented', async () => {
  const document = await documented(
    honoResponses,
    `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi countPages */
app.get('/pages', validate(() => ({})), (c) => {
  const pages = [1].map((page) => {
    return c.json({ page }, 202);
  });
  return c.json({ count: pages.length });
});
`,
  );

  assert.deepStrictEqual(document.statuses('GET /pages'), [
    '200',
    '400',
    '415',
  ]);
});

test('a response returned inside a callback the handler calls is not documented by the generic analyzer', async () => {
  const document = await documented(
    responseAnalyzer,
    `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown, _status?: number) => value };
app.get('/pages', validate(() => ({})), () => {
  const pages = [1].map((page) => {
    return output.json({ page }, 202);
  });
  return output.json({ count: pages.length });
});
export {};
`,
  );

  assert.deepStrictEqual(document.statuses('GET /pages'), ['200']);
});

test("a concise Hono handler documents the same responses as its block-bodied twin, its c.json() 200 beside validate()'s errors", async () => {
  const document = await documented(
    honoResponses,
    `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getConcise */
app.get('/concise', validate(() => ({})), (c) => c.json({ id: 1 }));
/** @openapi getBlock */
app.get('/block', validate(() => ({})), (c) => {
  return c.json({ id: 1 });
});
`,
  );

  assert.deepStrictEqual(document.statuses('GET /concise'), [
    '200',
    '400',
    '415',
  ]);
  assert.deepStrictEqual(
    document.propertyNames(document.body('GET /concise', 200)),
    ['id'],
  );
  assert.deepStrictEqual(
    document.operation('GET /concise').responses,
    document.operation('GET /block').responses,
  );
});

test('a concise Hono handler documents the status it passes to c.json()', async () => {
  const document = await documented(
    honoResponses,
    `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi createWidget */
app.post('/widgets', validate(() => ({})), (c) => c.json({ id: 1 }, 201));
`,
  );

  assert.deepStrictEqual(document.statuses('POST /widgets'), [
    '201',
    '400',
    '415',
  ]);
});

test('an async concise Hono handler documents the same responses as its block-bodied twin', async () => {
  const document = await documented(
    honoResponses,
    `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getConcise */
app.get('/concise', validate(() => ({})), async (c) => c.json({ id: 1 }));
/** @openapi getBlock */
app.get('/block', validate(() => ({})), async (c) => {
  return c.json({ id: 1 });
});
`,
  );

  assert.deepStrictEqual(
    document.propertyNames(document.body('GET /concise', 200)),
    ['id'],
  );
  assert.deepStrictEqual(
    document.operation('GET /concise').responses,
    document.operation('GET /block').responses,
  );
});

test('a Hono handler that returns a parenthesized c.json() documents the same responses as one that returns it bare', async () => {
  const document = await documented(
    honoResponses,
    `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getConcise */
app.get('/concise', validate(() => ({})), (c) => (c.json({ id: 1 })));
/** @openapi getBlock */
app.get('/block', validate(() => ({})), (c) => {
  return (c.json({ id: 1 }));
});
/** @openapi getBare */
app.get('/bare', validate(() => ({})), (c) => c.json({ id: 1 }));
`,
  );

  const bare = document.operation('GET /bare').responses;
  assert.ok(document.statuses('GET /bare').includes('200'));
  assert.deepStrictEqual(document.operation('GET /concise').responses, bare);
  assert.deepStrictEqual(document.operation('GET /block').responses, bare);
});

test('a Hono handler with an early return documents each response with its own status and body', async () => {
  const document = await documented(
    honoResponses,
    `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getWidget */
app.get('/widget', validate(() => ({})), (c) => {
  if (c.req.header('x-missing')) {
    return c.json({ error: 'missing' }, 404);
  }
  return c.json({ id: 'w1' });
});
`,
  );

  assert.deepStrictEqual(document.statuses('GET /widget'), [
    '200',
    '400',
    '404',
    '415',
  ]);
  assert.deepStrictEqual(
    document.propertyNames(document.body('GET /widget', 404)),
    ['error'],
  );
  assert.deepStrictEqual(
    document.propertyNames(document.body('GET /widget', 200)),
    ['id'],
  );
});

test('a handler with an early return documents each output response with its own status and body', async () => {
  const document = await documented(
    responseAnalyzer,
    `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown, _status?: number) => value };
declare const missing: boolean;
app.get('/widget', validate(() => ({})), () => {
  if (missing) {
    return output.json({ error: 'missing' }, 404);
  }
  return output.json({ id: 'w1' });
});
export {};
`,
  );

  assert.deepStrictEqual(document.statuses('GET /widget'), ['200', '404']);
  assert.deepStrictEqual(
    document.propertyNames(document.body('GET /widget', 404)),
    ['error'],
  );
  assert.deepStrictEqual(
    document.propertyNames(document.body('GET /widget', 200)),
    ['id'],
  );
});

test('a concise handler documents the same output response as its block-bodied twin', async () => {
  const document = await documented(
    responseAnalyzer,
    `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown, _status?: number) => value };
app.get('/concise', validate(() => ({})), () => output.json({ id: 'w1' }));
app.get('/block', validate(() => ({})), () => {
  return output.json({ id: 'w1' });
});
export {};
`,
  );

  assert.deepStrictEqual(
    document.propertyNames(document.body('GET /concise', 200)),
    ['id'],
  );
  assert.deepStrictEqual(
    document.operation('GET /concise').responses,
    document.operation('GET /block').responses,
  );
});

test('the client generated for a concise Hono handler types its success response', async () => {
  await using workspace = await analysisWorkspace(
    'returned-responses-client-',
    {
      'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getWidget */
app.get('/widget', validate(() => ({})), (c) => c.json({ id: Number('1'), name: String('w') }));
`,
    },
  );
  using project = openAnalysisProject(workspace.tsconfig);
  const spec = await analyze(project, { responseAnalyzer: honoResponses });
  const output = join(workspace.path, 'client');
  await generate(
    {
      openapi: '3.1.0',
      info: { title: 'Widgets', version: '1.0.0' },
      paths: spec.paths,
      components: spec.components,
    },
    {
      output,
      name: 'Widgets',
      packageName: '@acme/sdk',
      readme: false,
      mode: 'full',
    },
  );
  const consumerPath = join(output, 'src', 'consumer.ts');
  await writeFile(
    consumerPath,
    `import { createWidgets } from './index.ts';
const client = createWidgets({ baseUrl: 'https://example.test' });
const widget = await client.request('GET /widget', {});
const id: number = widget.id;
const name: string = widget.name;
// @ts-expect-error id is a number.
const wrong: string = widget.id;
void [id, name, wrong];
`,
  );

  const { files, diagnostics } = typecheck(join(output, 'tsconfig.json'));

  assert.ok(files.includes(consumerPath));
  assert.deepStrictEqual(diagnostics, []);
});

test('a Hono handler that returns a Response through satisfies or as documents the status it constructs, as one that returns it bare', async () => {
  const document = await documented(
    honoResponses,
    `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getSatisfies */
app.get('/satisfies', validate(() => ({})), () => new Response('hi', { status: 201 }) satisfies Response);
/** @openapi getAs */
app.get('/as', validate(() => ({})), () => {
  return new Response('hi', { status: 201 }) as Response;
});
/** @openapi getBare */
app.get('/bare', validate(() => ({})), () => new Response('hi', { status: 201 }));
`,
  );

  const bare = document.operation('GET /bare').responses;
  assert.ok(document.statuses('GET /bare').includes('201'));
  assert.deepStrictEqual(document.operation('GET /satisfies').responses, bare);
  assert.deepStrictEqual(document.operation('GET /as').responses, bare);
});
