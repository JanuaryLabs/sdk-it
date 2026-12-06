import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { loadSpec } from '@sdk-it/spec';
import { typecheck, workspaceDirectory } from '@sdk-it/testing';
import { generate } from '@sdk-it/typescript';

test('a component key past a file name limit generates a client that type-checks and reads the body', async () => {
  await using workspace = await workspaceDirectory('long-component-key-');
  const key = `Report${'SectionSummaryEntry'.repeat(10)}Body`;
  assert.equal(key.length, 200, 'OpenAPI puts no length limit on a key');
  const specPath = join(workspace.path, 'openapi.json');
  await writeFile(
    specPath,
    JSON.stringify({
      openapi: '3.1.0',
      info: { title: 'Reports', version: '1.0.0' },
      servers: [{ url: 'https://api.test' }],
      paths: {
        '/report': {
          get: {
            operationId: 'getReport',
            tags: ['reports'],
            responses: {
              '200': {
                description: 'The report',
                content: {
                  'application/json': {
                    schema: { $ref: `#/components/schemas/${key}` },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          [key]: {
            type: 'object',
            properties: { title: { type: 'string' } },
            required: ['title'],
          },
        },
      },
    }),
  );

  await generate((await loadSpec(specPath)).spec, {
    output: workspace.path,
    name: 'Reports',
    packageName: '@acme/reports',
    readme: false,
    mode: 'full',
  });
  const { diagnostics } = typecheck(join(workspace.path, 'tsconfig.json'));
  const { createReports } = await import(
    pathToFileURL(join(workspace.path, 'src/index.ts')).href
  );
  const client = createReports({
    baseUrl: 'https://api.test',
    fetch: async () => Response.json({ title: 'Q3' }),
  });

  assert.deepStrictEqual(diagnostics, []);
  assert.deepStrictEqual(await client.request('GET /report', {}), {
    title: 'Q3',
  });
});
