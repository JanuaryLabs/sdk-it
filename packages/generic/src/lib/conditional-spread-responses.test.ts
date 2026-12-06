import assert from 'node:assert/strict';
import test from 'node:test';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { analysisWorkspace } from '@sdk-it/testing';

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

function resolve(schema: any, schemas: Record<string, any>) {
  return schema.$ref ? schemas[schema.$ref.split('/').at(-1)] : schema;
}

test('a property from a conditional spread is optional in the response schema, at every depth', async () => {
  await using dir = await analysisWorkspace(
    'conditional-spread-responses-',
    { 'route.ts': route },
    { strict: true },
  );
  using project = openAnalysisProject(dir.tsconfig);
  const { paths, components } = JSON.parse(
    JSON.stringify(await analyze(project, { responseAnalyzer })),
  );

  const body = resolve(
    paths['/ratings'].get.responses['200'].content['application/json'].schema,
    components.schemas,
  );
  const rating = resolve(body.properties.ratings.items, components.schemas);
  assert.deepStrictEqual(rating.required, ['id']);
  const reason = resolve(rating.properties.reason, components.schemas);
  assert.deepStrictEqual(reason.required, ['code']);
  assert.deepStrictEqual(reason.properties.note, { type: 'string' });
});
