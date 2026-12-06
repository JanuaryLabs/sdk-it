import assert from 'node:assert/strict';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { typecheck, workspaceDirectory } from '@sdk-it/testing';
import { generate } from '@sdk-it/typescript';

test('an app that imports the SDK package and exports a function returning client.request() emits its declarations with no annotation, since the SDK root exports RequestPromise', async () => {
  await using workspace = await workspaceDirectory('request-promise-');
  await generate(
    {
      openapi: '3.1.0',
      info: { title: 'Pets', version: '1.0.0' },
      servers: [{ url: 'https://pets.test' }],
      paths: {
        '/pets': {
          get: {
            operationId: 'listPets',
            responses: {
              '200': {
                description: 'The pets',
                content: {
                  'application/json': {
                    schema: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
            },
          },
        },
      },
    },
    {
      output: join(workspace.path, 'sdk'),
      name: 'Pets',
      packageName: '@acme/pets',
      readme: false,
      mode: 'full',
    },
  );
  await mkdir(join(workspace.path, 'app/src'), { recursive: true });
  await mkdir(join(workspace.path, 'app/node_modules/@acme'), {
    recursive: true,
  });
  await symlink(
    join(workspace.path, 'sdk'),
    join(workspace.path, 'app/node_modules/@acme/pets'),
    'dir',
  );
  await writeFile(
    join(workspace.path, 'app/src/pets.ts'),
    `import { createPets } from '@acme/pets';
const client = createPets({ baseUrl: 'https://pets.test' });
export function pets() {
  return client.request('GET /pets', {});
}
`,
  );
  const generated = JSON.parse(
    await readFile(join(workspace.path, 'sdk/tsconfig.json'), 'utf8'),
  );

  const { diagnostics } = typecheck({
    directory: join(workspace.path, 'app'),
    tsconfig: {
      include: ['src/**/*.ts'],
      compilerOptions: {
        ...generated.compilerOptions,
        noEmit: false,
        declaration: true,
        emitDeclarationOnly: true,
        outDir: 'types',
      },
    },
  });

  assert.deepStrictEqual(diagnostics, []);
});
