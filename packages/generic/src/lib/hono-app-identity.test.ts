import assert from 'node:assert/strict';
import { test } from 'node:test';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { analysisWorkspace } from '@sdk-it/testing';

/** Analyzes `route.ts`, beside `files`, with the Hono analyzer and returns its paths as consumers write them to openapi.json. */
async function documentedPaths(
  route: string,
  files: Record<string, string> = {},
) {
  await using workspace = await analysisWorkspace('hono-app-identity-', {
    'route.ts': route,
    ...files,
  });
  using project = openAnalysisProject(workspace.tsconfig);
  const { paths } = await analyze(project, { responseAnalyzer });
  return JSON.parse(JSON.stringify(paths));
}

test("an app built only from a Hono subclass that a package ships as declarations, such as @hono/zod-openapi's OpenAPIHono, documents its routes", async () => {
  const paths = await documentedPaths(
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

  assert.deepStrictEqual(paths['/models']?.get?.responses?.['200']?.content, {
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
  const paths = await documentedPaths(`import { Hono } from 'hono/tiny';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
app.post('/runs', validate(() => ({})), () => new Response(null, { status: 201 }));
`);

  assert.deepStrictEqual(paths['/runs']?.post?.responses?.['201'], {
    description: 'Response for 201',
  });
});

test("an app built from hono/quick's Hono documents its routes", async () => {
  const paths = await documentedPaths(`import { Hono } from 'hono/quick';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
app.delete('/runs/:id', validate(() => ({})), () => new Response(null, { status: 204 }));
`);

  assert.deepStrictEqual(paths['/runs/{id}']?.delete?.responses?.['204'], {
    description: 'Response for 204',
  });
});
