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

test("an app built only from a Hono subclass that a package ships as declarations, such as @hono/zod-openapi's OpenAPIHono, documents its routes", async () => {
  const document = await documented(
    `import { OpenAPIHono } from 'zod-openapi-like';
import { validate } from '@sdk-it/hono/runtime';
export const app = new OpenAPIHono();
app.get('/models', validate(() => ({})), (c) => c.json({ id: 'm1' }));
app.notFound((c) => c.json({ missing: true }, 404));
`,
    {
      'node_modules/zod-openapi-like/package.json':
        '{ "name": "zod-openapi-like", "type": "module", "types": "./index.d.ts" }',
      'node_modules/zod-openapi-like/index.d.ts': `import { Hono } from 'hono';
export declare class OpenAPIHono extends Hono {}
`,
    },
  );

  assert.deepStrictEqual(document.response('GET /models', 200).content, {
    'application/json': {
      schema: {
        type: 'object',
        required: ['id'],
        additionalProperties: false,
        properties: { id: { type: 'string', enum: ['m1'] } },
      },
    },
  });
});

test("an app built from hono/tiny's Hono documents its routes", async () => {
  const document = await documented(`import { Hono } from 'hono/tiny';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
app.post('/runs', validate(() => ({})), () => new Response(null, { status: 201 }));
`);

  assert.deepStrictEqual(document.response('POST /runs', 201), {
    description: 'Response for 201',
  });
});

test("an app built from hono/quick's Hono documents its routes", async () => {
  const document = await documented(`import { Hono } from 'hono/quick';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
app.delete('/runs/:id', validate(() => ({})), () => new Response(null, { status: 204 }));
`);

  assert.deepStrictEqual(document.response('DELETE /runs/{id}', 204), {
    description: 'Response for 204',
  });
});
