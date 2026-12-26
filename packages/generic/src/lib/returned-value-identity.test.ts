import assert from 'node:assert/strict';
import { test } from 'node:test';

import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { type AnalyzedDocument, analyzedDocument } from '@sdk-it/testing';

/** Analyzes `route.ts`, beside `files`, with the Hono analyzer. */
function documented(
  route: string,
  files: Record<string, string> = {},
): Promise<AnalyzedDocument> {
  return analyzedDocument({ 'route.ts': route, ...files }, (project) =>
    analyze(project, { responseAnalyzer }),
  );
}

test('a returned new globalThis.Response is the Fetch Response it constructs', async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
app.post('/runs', validate(() => ({})), () => {
  return new globalThis.Response(null, { status: 201 });
});
`);

  assert.deepStrictEqual(document.response('POST /runs', 201), {
    description: 'Response for 201',
  });
});

test('a returned instance of a local class named Response is no Fetch Response', async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class Response {
  constructor(readonly body: string, readonly init: { status: number }) {}
}
app.get('/teapot', validate(() => ({})), () => {
  return new Response('short and stout', { status: 418 });
});
`);

  assert.deepStrictEqual(document.statuses('GET /teapot'), ['400', '415']);
});

test("hono/streaming's streamText imported under another name sends chunked text", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { streamText as st } from 'hono/streaming';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
app.get('/story', validate(() => ({})), (c) => {
  return st(c, async (stream) => {
    await stream.write('once upon a time');
  });
});
`);

  assert.deepStrictEqual(document.response('GET /story', 200), {
    description: 'Response for 200',
    headers: {
      'Transfer-Encoding': { schema: { type: 'string', enum: ['chunked'] } },
    },
    content: { 'text/plain': { schema: { type: 'string' } } },
  });
});

test("hono/streaming's streamText re-exported by a package that ships only declarations sends chunked text", async () => {
  const document = await documented(
    `import { Hono } from 'hono';
import { streamText } from 'ai-streaming';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
app.get('/story', validate(() => ({})), (c) => {
  return streamText(c, async (stream) => {
    await stream.write('once upon a time');
  });
});
`,
    {
      'node_modules/ai-streaming/package.json':
        '{ "name": "ai-streaming", "type": "module", "types": "./index.d.ts" }',
      'node_modules/ai-streaming/index.d.ts':
        "export { streamText } from 'hono/streaming';\n",
    },
  );

  assert.deepStrictEqual(document.response('GET /story', 200), {
    description: 'Response for 200',
    headers: {
      'Transfer-Encoding': { schema: { type: 'string', enum: ['chunked'] } },
    },
    content: { 'text/plain': { schema: { type: 'string' } } },
  });
});

test('a returned call of a local function named streamText is no hono stream', async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
function streamText(prompt: string) {
  return { prompt };
}
app.get('/story', validate(() => ({})), () => {
  return streamText('once upon a time');
});
`);

  assert.deepStrictEqual(document.statuses('GET /story'), ['400', '415']);
});

test('the Content-Type of new globalThis.Headers names the media type of a returned Response', async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
app.get('/report', validate(() => ({})), () => {
  return new Response(new Uint8Array(), {
    status: 200,
    headers: new globalThis.Headers({ 'Content-Type': 'application/pdf' }),
  });
});
`);

  assert.deepStrictEqual(document.response('GET /report', 200), {
    description: 'Response for 200',
    content: { 'application/pdf': { schema: {} } },
  });
});
