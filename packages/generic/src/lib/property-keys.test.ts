import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  analyze,
  responseAnalyzer as genericResponseAnalyzer,
} from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { type AnalyzedDocument, analyzedDocument } from '@sdk-it/testing';

/** Analyzes `route.ts` with the Hono analyzer and returns its document. */
function documented(route: string): Promise<AnalyzedDocument> {
  return analyzedDocument({ 'route.ts': route }, (project) =>
    analyze(project, { responseAnalyzer }),
  );
}

/** A route that returns `c.json(<body>)`. */
function returnsJson(body: string) {
  return `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getItem */
app.get('/item', validate(() => ({})), (c) => {
  return c.json(${body});
});
`;
}

test('a quoted key of a returned object literal is the key JSON.stringify writes', async () => {
  const document = await documented(
    returnsJson(`{ 'content-type': 'x', plain: 1 }`),
  );

  const body = document.inline(document.body('GET /item', 200));
  assert.deepStrictEqual(document.propertyNames(body), [
    'content-type',
    'plain',
  ]);
  assert.deepStrictEqual(body.required, ['content-type', 'plain']);
});

test('a computed key of a returned object literal is the string it evaluates to', async () => {
  const document = await documented(returnsJson('{ [`k`]: 1 }'));

  const body = document.body('GET /item', 200);
  assert.deepStrictEqual(document.propertyNames(body), ['k']);
});

test('a numeric key of a returned object literal is the number in decimal, as JSON.stringify writes it', async () => {
  const document = await documented(returnsJson('{ 0x10: 1 }'));

  const body = document.body('GET /item', 200);
  assert.deepStrictEqual(document.propertyNames(body), ['16']);
});

test('a computed key whose type is no literal is left out of a returned object literal', async () => {
  const document = await documented(
    returnsJson('{ [String(Math.random())]: 1, plain: 1 }'),
  );

  const body = document.body('GET /item', 200);
  assert.deepStrictEqual(document.propertyNames(body), ['plain']);
});

test("a quoted message of an HTTPException's options is the text its response sends", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getItem */
app.get('/item', validate(() => ({})), () => {
  throw new HTTPException(404, { 'message': 'gone' });
});
`);

  assert.deepStrictEqual(document.response('GET /item', 404).content, {
    'text/plain': { schema: { type: 'string', enum: ['gone'] } },
  });
});

test('a quoted field of a thrown error class is the member app.onError reads', async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class QuotaError extends Error {
  'code' = 'quota_exceeded';
}
/** @openapi getItem */
app.get('/item', validate(() => ({})), () => {
  throw new QuotaError('Over quota');
});
app.onError((error, c) => {
  if (error instanceof QuotaError) {
    return c.json({ code: error.code }, 429);
  }
  return c.json({ code: 'unknown' }, 500);
});
`);

  const body = document.body('GET /item', 429);
  assert.deepStrictEqual(document.property(body, 'code'), {
    type: 'string',
    enum: ['quota_exceeded'],
  });
});

test("a quoted cause of Error's options is the cause app.onError reads", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class DiskError extends Error {
  constructor() {
    super('Disk failed', { 'cause': 'disk_full' });
  }
}
/** @openapi getItem */
app.get('/item', validate(() => ({})), () => {
  throw new DiskError();
});
app.onError((error, c) => {
  if (error instanceof DiskError) {
    return c.json({ cause: error.cause }, 507);
  }
  return c.json({ cause: 'unknown' }, 500);
});
`);

  const body = document.body('GET /item', 507);
  assert.deepStrictEqual(document.property(body, 'cause'), {
    type: 'string',
    enum: ['disk_full'],
  });
});

test("a quoted status of an evlog catalog call's options is the status its response sends", async () => {
  const document = await analyzedDocument(
    {
      'catalog.ts': `import { defineErrorCatalog } from 'evlog';
export const billingErrors = defineErrorCatalog('billing', {
  UNKNOWN: { status: 500, message: 'Something failed' },
});
`,
      'route.ts': `import { Hono } from 'hono';
import { EvlogError } from 'evlog';
import { validate } from '@sdk-it/hono/runtime';
import { billingErrors } from './catalog.ts';
export const app = new Hono();
app.onError((error, c) => {
  if (error instanceof EvlogError) {
    return c.json({ error: error.message }, error.status);
  }
  throw error;
});
/** @openapi pay */
app.post('/pay', validate(() => ({})), () => {
  throw billingErrors.UNKNOWN({ 'status': 503 });
});
`,
    },
    (project) => analyze(project, { responseAnalyzer }),
  );

  assert.ok(document.statuses('POST /pay').includes('503'));
});

test('a quoted status of a thrown ProblemDetailsException is its response status', async () => {
  const document = await analyzedDocument(
    {
      'route.ts': `import { validate } from '@sdk-it/hono/runtime';
import { Hono } from 'hono';
const app = new Hono();
class ProblemDetailsException extends Error {
  constructor(readonly problem: { status: number; title: string }) {
    super(problem.title);
  }
}
/** @openapi getResource */
app.get('/resource', validate(() => ({})), () => {
  throw new ProblemDetailsException({ 'status': 404, title: 'Gone' });
});
`,
    },
    (project) =>
      analyze(project, { responseAnalyzer: genericResponseAnalyzer }),
  );

  assert.ok(document.statuses('GET /resource').includes('404'));
});
