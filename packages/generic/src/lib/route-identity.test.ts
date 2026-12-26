import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';

import { valueAtPointer } from '@sdk-it/core/json-pointer.js';
import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { AnalyzedDocument, analysisWorkspace } from '@sdk-it/testing';

/** The paths and components of `route.ts`, as plain objects that two analyses can be compared by. */
async function analyzeRoute(route: string) {
  await using workspace = await analysisWorkspace('route-identity-', {
    'route.ts': route,
  });
  using project = openAnalysisProject(workspace.tsconfig);
  const { paths, components } = await analyze(project, { responseAnalyzer });
  return { paths, components };
}

/** The operations of `route.ts`, each as `<METHOD> <path> <operationId>`. */
async function operations(route: string) {
  const { paths } = await analyzeRoute(route);
  return Object.entries(paths).flatMap(([path, item]) =>
    Object.keys(item).map(
      (method) =>
        `${method.toUpperCase()} ${path} ${String(valueAtPointer(item, [method, 'operationId']))}`,
    ),
  );
}

test('a route whose validate is imported under another name is documented', async () => {
  const documented = await operations(`import { Hono } from 'hono';
import { validate as check } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getHealth */
app.get('/health', check(() => ({})), (c) => c.json({ ok: true }));
`);

  assert.deepStrictEqual(documented, ['GET /health getHealth']);
});

test('a route whose path is a const is documented at the const value', async () => {
  const documented = await operations(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
const HISTORY_PATH = '/history';
/** @openapi getHistory */
app.get(HISTORY_PATH, validate(() => ({})), (c) => c.json({ ok: true }));
`);

  assert.deepStrictEqual(documented, ['GET /history getHistory']);
});

test('a route whose handler is a function expression is documented', async () => {
  const documented = await operations(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getHealth */
app.get('/health', validate(() => ({})), async function (c) {
  return c.json({ ok: true });
});
`);

  assert.deepStrictEqual(documented, ['GET /health getHealth']);
});

test('a route whose handler is passed by reference is documented', async () => {
  const documented =
    await operations(`import { Hono, type Context } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
function health(c: Context) {
  return c.json({ ok: true });
}
/** @openapi getHealth */
app.get('/health', validate(() => ({})), health);
`);

  assert.deepStrictEqual(documented, ['GET /health getHealth']);
});

test('a get call on an object that is not a Hono app is not a route', async () => {
  const documented =
    await operations(`import { validate } from '@sdk-it/hono/runtime';
const cache = { get: (..._args: unknown[]) => undefined };
cache.get('/health', validate(() => ({})), () => ({ ok: true }));
`);

  assert.deepStrictEqual(documented, []);
});

test('a route whose path is not one string literal fails analysis, naming the route and the fix', async () => {
  await assert.rejects(
    operations(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
declare const prefix: string;
app.get(\`\${prefix}/health\`, validate(() => ({})), (c) => c.json({ ok: true }));
`),
    (error: Error) => {
      assert.match(error.message, /route\.ts:5:1/);
      assert.match(error.message, /as const/);
      return true;
    },
  );
});

const validateErrors = {
  '400': {
    description: 'Response for 400',
    content: {
      'text/plain': {
        schema: { $ref: '#/components/schemas/validate400_text_plain' },
      },
    },
  },
  '415': {
    description: 'Response for 415',
    content: {
      'text/plain': {
        schema: { $ref: '#/components/schemas/validate415_text_plain' },
      },
    },
  },
};

test('a validate imported under another name documents the same responses and components as validate', async () => {
  const route = (name: string) => `import { Hono } from 'hono';
import { validate as ${name} } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getHealth */
app.get('/health', ${name}(() => ({})), (c) => c.json({ ok: true }));
`;

  const aliased = await analyzeRoute(route('check'));
  const direct = await analyzeRoute(route('validate'));

  const document = new AnalyzedDocument(aliased);
  assert.deepStrictEqual(
    {
      '400': document.response('GET /health', 400),
      '415': document.response('GET /health', 415),
    },
    validateErrors,
  );
  assert.deepStrictEqual(aliased, direct);
});

test('a route validated with openapi documents the same responses and components as validate', async () => {
  const route = (name: string) => `import { Hono } from 'hono';
import { ${name} } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getHealth */
app.get('/health', ${name}(() => ({})), (c) => c.json({ ok: true }));
`;

  const viaOpenapi = await analyzeRoute(route('openapi'));
  const direct = await analyzeRoute(route('validate'));

  const document = new AnalyzedDocument(viaOpenapi);
  assert.deepStrictEqual(
    {
      '400': document.response('GET /health', 400),
      '415': document.response('GET /health', 415),
    },
    validateErrors,
  );
  assert.deepStrictEqual(viaOpenapi, direct);
});
