import { test } from '@zukhruf/parameterized-test';
import { Hono } from 'hono';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import {
  AnalyzedDocument,
  analysisWorkspace,
  loadGeneratedModule,
} from '@sdk-it/testing';

void test('OpenAPI stringbool body inputs match the JSON accepted by the route', async (t) => {
  await using workspace = await analysisWorkspace('stringbool-input-', {
    'route.ts': `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/** @openapi updateSettings */
app.post('/settings', validate((payload) => ({
  active: { select: payload.body.active, against: z.stringbool() },
})), (c) => {
  return c.json({ active: c.get('input').active });
});
`,
  });

  const module = await loadGeneratedModule(join(workspace.path, 'route.ts'));
  const app = module.value('app');
  assert.ok(app instanceof Hono, 'route.ts exports its Hono app');
  await test.each(
    [
      ['true', true],
      ['false', false],
    ] as const,
    ([active, expected]) =>
      t.test(`reads the string '${active}' as a boolean`, async () => {
        const response = await app.request('/settings', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ active }),
        });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { active: expected });
      }),
  );
  await test.each([true, false], (active) =>
    t.test(`refuses the boolean ${String(active)}`, async () => {
      const response = await app.request('/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ active }),
      });
      assert.equal(response.status, 400);
    }),
  );

  using project = openAnalysisProject(workspace.tsconfig);
  const document = new AnalyzedDocument(
    await analyze(project, { responseAnalyzer }),
  );
  const body = document.inline(document.requestBody('POST /settings'));
  const active = document.inline(document.property(body, 'active'));
  assert.equal(active.type, 'string');
  assert.deepEqual(body.required, ['active']);
});
