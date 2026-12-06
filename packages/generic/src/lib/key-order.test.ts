import assert from 'node:assert/strict';
import test from 'node:test';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { analysisWorkspace } from '@sdk-it/testing';

test('a response documents its properties and required list in code-point order, the same on every machine whatever its locale', async () => {
  await using dir = await analysisWorkspace('key-order-', {
    'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getEntry */
app.get('/entry', validate(() => ({})), (c) =>
  c.json({ z: 1, ä: 2, id: 'e1', Name: 'n', _tag: 't' }),
);
`,
  });
  using project = openAnalysisProject(dir.tsconfig);
  const { paths } = JSON.parse(
    JSON.stringify(await analyze(project, { responseAnalyzer })),
  );

  const body =
    paths['/entry'].get.responses['200'].content['application/json'].schema;
  const codePoint = ['Name', '_tag', 'id', 'z', 'ä'];
  assert.deepStrictEqual(
    ['z', 'ä', 'id', 'Name', '_tag'].toSorted(),
    codePoint,
    'Array.prototype.sort with no comparator is the code-point order',
  );
  assert.deepStrictEqual(body.required, codePoint);
  assert.deepStrictEqual(Object.keys(body.properties), codePoint);
});
