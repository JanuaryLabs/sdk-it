import assert from 'node:assert/strict';
import { test } from 'node:test';

import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { analyzedDocument } from '@sdk-it/testing';

test('a middleware exported under an empty name shares one component, as every named middleware does', async () => {
  const document = await analyzedDocument(
    {
      'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
import { '' as guard } from './guard.cts';
export const app = new Hono();
/** @openapi listItems */
app.get('/items', guard, validate(() => ({})), (c) => c.json({ ok: true }));
/** @openapi listOrders */
app.get('/orders', guard, validate(() => ({})), (c) => c.json({ ok: true }));
`,
      'guard.cts': `import type { Context, Next } from 'hono';
export = {
  '': async (c: Context, next: Next) => {
    if (!c.req.header('x-user')) return c.json({ error: 'signed_out' as const }, 401);
    await next();
  },
};
`,
    },
    (project) => analyze(project, { responseAnalyzer }),
  );

  const shared = { $ref: '#/components/schemas/401_application_json' };
  assert.deepStrictEqual(document.body('GET /items', 401), shared);
  assert.deepStrictEqual(document.body('GET /orders', 401), shared);
  assert.deepStrictEqual(
    document.literals(
      document.property(document.component('401_application_json'), 'error'),
    ),
    ['signed_out'],
  );
});
