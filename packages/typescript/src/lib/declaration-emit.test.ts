import { test } from '@zukhruf/parameterized-test';
import { Command } from '@zukhruf/process';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { OpenAPIObject, PathsObject } from 'openapi3-ts/oas31';

import { tscPath, workspaceDirectory } from '@sdk-it/testing';
import { generate, renderModule } from '@sdk-it/typescript';

/**
 * One tag of 600 operations, each with a JSON body and a 4XX range. On
 * TypeScript 7.1 an endpoint table of 500 such operations already passed the
 * length the compiler serializes an inferred type to (TS7056).
 */
function wideSpec(): OpenAPIObject {
  const paths: PathsObject = {};
  for (let index = 0; index < 600; index++) {
    paths[`/items${index}/{id}`] = {
      get: {
        operationId: `getItem${index}`,
        tags: ['items'],
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string' },
          },
          { in: 'query', name: 'limit', schema: { type: 'integer' } },
        ],
        responses: {
          '200': {
            description: 'Item',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Item' },
              },
            },
          },
          '4XX': {
            description: 'Problem',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Problem' },
              },
            },
          },
        },
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: { title: 'Wide', version: '1.0.0' },
    servers: [{ url: 'https://wide.test' }],
    paths,
    components: {
      schemas: {
        Item: {
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
        },
        Problem: {
          type: 'object',
          properties: { message: { type: 'string' } },
          required: ['message'],
        },
      },
    },
  };
}

/** The CLI's project compile options, declarations only. */
async function emitDeclarations(directory: string, signal: AbortSignal) {
  await writeFile(
    join(directory, 'tsconfig.declarations.json'),
    JSON.stringify({
      compilerOptions: {
        declaration: true,
        emitDeclarationOnly: true,
        module: 'esnext',
        moduleResolution: 'bundler',
        noEmitOnError: true,
        outDir: 'declarations',
        rewriteRelativeImportExtensions: true,
        skipLibCheck: true,
        strict: true,
        target: 'esnext',
        verbatimModuleSyntax: true,
      },
      include: ['**/*.ts'],
      exclude: ['declarations'],
    }),
  );
  return new Command(
    process.execPath,
    [
      tscPath(),
      '-p',
      join(directory, 'tsconfig.declarations.json'),
      '--pretty',
      'false',
    ],
    { env: process.env, clock: globalThis },
  ).run({ signal });
}

void test.each(['full', 'minimal'] as const, (mode) =>
  test(`a ${mode} SDK of 600 operations emits its declarations`, async (t) => {
    await using workspace = await workspaceDirectory('declaration-emit-');
    await generate(wideSpec(), {
      output: workspace.path,
      name: 'Wide',
      packageName: '@acme/wide',
      mode,
      readme: false,
    });

    const { exitCode, output } = await emitDeclarations(
      mode === 'full' ? join(workspace.path, 'src') : workspace.path,
      t.signal,
    );

    assert.equal(exitCode, 0, output);
  }),
);

void test('a one-module SDK of 600 operations emits its declarations', async (t) => {
  await using workspace = await workspaceDirectory('declaration-emit-');
  const { text } = await renderModule(wideSpec(), { name: 'Wide' });
  await writeFile(join(workspace.path, 'wide.ts'), text);

  const { exitCode, output } = await emitDeclarations(workspace.path, t.signal);

  assert.equal(exitCode, 0, output);
});
