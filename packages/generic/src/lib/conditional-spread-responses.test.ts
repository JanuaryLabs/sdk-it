import assert from 'node:assert/strict';
import test from 'node:test';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { AnalyzedDocument, analysisWorkspace } from '@sdk-it/testing';

const route = `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

interface Rating {
  id: string;
  reason: { code: string; note: string | null } | null;
}

function listRatings(): Rating[] {
  return [];
}

export const app = new Hono();

/** @openapi listRatings */
app.get('/ratings', validate(() => ({})), (c) => {
  return c.json({
    ratings: listRatings().map((rating) => ({
      id: rating.id,
      ...(rating.reason && {
        reason: {
          code: rating.reason.code,
          ...(rating.reason.note !== null && { note: rating.reason.note }),
        },
      }),
    })),
  });
});
`;

test('a property from a conditional spread is optional in the response schema, at every depth', async () => {
  await using dir = await analysisWorkspace(
    'conditional-spread-responses-',
    { 'route.ts': route },
    { strict: true },
  );
  using project = openAnalysisProject(dir.tsconfig);
  const document = new AnalyzedDocument(
    await analyze(project, { responseAnalyzer }),
  );

  const body = document.body('GET /ratings', 200);
  const rating = document.items(document.property(body, 'ratings'));
  assert.deepStrictEqual(document.inline(rating).required, ['id']);
  const reason = document.property(rating, 'reason');
  assert.deepStrictEqual(document.inline(reason).required, ['code']);
  assert.deepStrictEqual(document.property(reason, 'note'), { type: 'string' });
});
