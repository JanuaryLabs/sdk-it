import assert from 'node:assert/strict';
import { test } from 'node:test';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { analysisWorkspace } from '@sdk-it/testing';

/** Analyzes `route.ts` with the Hono analyzer and returns its paths as consumers write them to openapi.json. */
async function documentedPaths(
  route: string,
  files: Record<string, string> = {},
) {
  await using workspace = await analysisWorkspace('returned-value-identity-', {
    'route.ts': route,
    ...files,
  });
  using project = openAnalysisProject(workspace.tsconfig);
  const { paths } = await analyze(project, { responseAnalyzer });
  return JSON.parse(JSON.stringify(paths));
}

test('a returned new globalThis.Response is the Fetch Response it constructs', async () => {
  const paths = await documentedPaths(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
app.post('/runs', validate(() => ({})), () => {
  return new globalThis.Response(null, { status: 201 });
});
`);

  assert.deepStrictEqual(paths['/runs'].post.responses['201'], {
    description: 'Response for 201',
  });
});

test('a returned instance of a local class named Response is no Fetch Response', async () => {
  const paths = await documentedPaths(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class Response {
  constructor(readonly body: string, readonly init: { status: number }) {}
}
app.get('/teapot', validate(() => ({})), () => {
  return new Response('short and stout', { status: 418 });
});
`);

  assert.deepStrictEqual(Object.keys(paths['/teapot'].get.responses).sort(), [
    '400',
    '415',
  ]);
});

test("hono/streaming's streamText imported under another name sends chunked text", async () => {
  const paths = await documentedPaths(`import { Hono } from 'hono';
import { streamText as st } from 'hono/streaming';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
app.get('/story', validate(() => ({})), (c) => {
  return st(c, async (stream) => {
    await stream.write('once upon a time');
  });
});
`);

  assert.deepStrictEqual(paths['/story'].get.responses['200'], {
    description: 'Response for 200',
    headers: {
      'Transfer-Encoding': { schema: { type: 'string', enum: ['chunked'] } },
    },
    content: { 'text/plain': { schema: { type: 'string' } } },
  });
});

test("hono/streaming's streamText re-exported by a package that ships only declarations sends chunked text", async () => {
  const paths = await documentedPaths(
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

  assert.deepStrictEqual(paths['/story'].get.responses['200'], {
    description: 'Response for 200',
    headers: {
      'Transfer-Encoding': { schema: { type: 'string', enum: ['chunked'] } },
    },
    content: { 'text/plain': { schema: { type: 'string' } } },
  });
});

test('a returned call of a local function named streamText is no hono stream', async () => {
  const paths = await documentedPaths(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
function streamText(prompt: string) {
  return { prompt };
}
app.get('/story', validate(() => ({})), () => {
  return streamText('once upon a time');
});
`);

  assert.deepStrictEqual(Object.keys(paths['/story'].get.responses).sort(), [
    '400',
    '415',
  ]);
});

test('the Content-Type of new globalThis.Headers names the media type of a returned Response', async () => {
  const paths = await documentedPaths(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
app.get('/report', validate(() => ({})), () => {
  return new Response(new Uint8Array(), {
    status: 200,
    headers: new globalThis.Headers({ 'Content-Type': 'application/pdf' }),
  });
});
`);

  assert.deepStrictEqual(paths['/report'].get.responses['200'], {
    description: 'Response for 200',
    content: { 'application/pdf': { schema: {} } },
  });
});
