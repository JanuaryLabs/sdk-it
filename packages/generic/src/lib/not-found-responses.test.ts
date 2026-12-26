import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';

import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { type AnalyzedDocument, analyzedDocument } from '@sdk-it/testing';

/** Analyzes `route.ts` with the Hono analyzer. */
function documented(route: string): Promise<AnalyzedDocument> {
  return analyzedDocument({ 'route.ts': route }, (project) =>
    analyze(project, { responseAnalyzer }),
  );
}

test("a route that returns c.notFound() documents the app's notFound response as its 404", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
declare function findMonitor(id: string): Promise<{ id: string } | undefined>;
/** @openapi getMonitor */
app.get('/monitors/:id', validate(() => ({})), async (c) => {
  const monitor = await findMonitor(c.req.param('id'));
  if (!monitor) return c.notFound();
  return c.json(monitor);
});
app.notFound((c) =>
  c.json({ error: { code: 'not_found', message: 'No such resource' } }, 404),
);
`);

  assert.ok(document.statuses('GET /monitors/{id}').includes('200'));
  assert.deepStrictEqual(
    document.property(
      document.body('GET /monitors/{id}', 404),
      'error',
      'code',
    ),
    { type: 'string', enum: ['not_found'] },
  );
});

test("a route that returns c.notFound() in an app with no notFound handler documents Hono's default 404 text", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
declare function findMonitor(id: string): Promise<{ id: string } | undefined>;
/** @openapi getMonitor */
app.get('/monitors/:id', validate(() => ({})), async (c) => {
  const monitor = await findMonitor(c.req.param('id'));
  if (!monitor) return c.notFound();
  return c.json(monitor);
});
`);

  const endpoint = 'GET /monitors/{id}';
  assert.deepStrictEqual(
    Object.keys(document.response(endpoint, 404).content ?? {}),
    ['text/plain'],
  );
  assert.deepStrictEqual(
    document
      .statuses(endpoint)
      .map((status) => document.response(endpoint, Number(status)))
      .filter(
        ({ description, content }) =>
          description === 'Response for 200' && content === undefined,
      ),
    [],
    'c.notFound() is not an empty 200',
  );
});

test('a route that never returns c.notFound() documents no 404, even when the app has a notFound handler', async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getHealth */
app.get('/health', validate(() => ({})), (c) => c.json({ ok: true }));
app.notFound((c) =>
  c.json({ error: { code: 'not_found', message: 'No such resource' } }, 404),
);
`);

  assert.equal(document.statuses('GET /health').includes('404'), false);
});
