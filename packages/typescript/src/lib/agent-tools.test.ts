import { build as esbuild } from 'esbuild';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { OpenAPIObject } from 'openapi3-ts/oas31';

import { generate } from '@sdk-it/typescript';

const execFileAsync = promisify(execFile);
const repoRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  '..',
);

function agentToolsSpec(): OpenAPIObject {
  return {
    openapi: '3.1.0',
    info: { title: 'Pet agent', version: '1.0.0' },
    tags: [
      {
        name: 'pet store-tools!',
        'x-name': "Pet owner's desk",
        'x-instructions': 'Use `catalog` and preserve ${literal} text.',
      },
    ],
    paths: {
      '/pets/{petId}': {
        get: {
          operationId: 'getPet',
          tags: ['pet store-tools!'],
          description:
            "Find the owner's `pet` while preserving ${literal} text.",
          'x-tool': {
            name: "owner's lookup",
            description:
              "Inspect the owner's `pet` and preserve ${literal} text.",
          },
          parameters: [
            {
              in: 'path',
              name: 'petId',
              required: true,
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { id: { type: 'string' } },
                    required: ['id'],
                  },
                },
              },
            },
          },
        },
      },
    },
  };
}

async function compileAndImportAgentTools(
  dir: string,
  agentTools: 'ai-sdk' | 'openai-agents',
) {
  await generate(agentToolsSpec(), {
    output: dir,
    name: 'Pet Agent',
    mode: 'full',
    agentTools,
    readme: false,
  });
  symlinkSync(join(repoRoot, 'node_modules'), join(dir, 'node_modules'), 'dir');

  await execFileAsync(
    process.execPath,
    [join(repoRoot, 'node_modules/typescript/bin/tsc'), '-p', dir],
    { cwd: dir },
  );

  const bundle = join(dir, 'bundle.mjs');
  await esbuild({
    entryPoints: [join(dir, 'src/index.ts')],
    bundle: true,
    packages: 'external',
    outfile: bundle,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
  });

  return import(`${pathToFileURL(bundle).href}?test=${crypto.randomUUID()}`);
}

test('openai-agents mode emits a compilable public tool export for punctuated metadata', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sdk-it-openai-agents-'));
  try {
    const generated = await compileAndImportAgentTools(dir, 'openai-agents');
    assert.ok(Array.isArray(generated.petstoreTools));
    assert.equal(generated.petstoreTools.length, 1);
    assert.equal(generated.petstoreTools[0].type, 'function');
    assert.equal(
      generated.petstoreTools[0].description,
      "Find the owner's `pet` while preserving ${literal} text.",
    );

    const packageJson = JSON.parse(
      readFileSync(join(dir, 'package.json'), 'utf8'),
    );
    assert.equal(packageJson.name, '@pet-agent/sdk');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ai-sdk mode emits a compilable public agent export for punctuated metadata', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sdk-it-ai-sdk-'));
  try {
    const generated = await compileAndImportAgentTools(dir, 'ai-sdk');
    const requests: unknown[] = [];
    const agent = generated.petstoreTools({
      request: async (endpoint: string, input: unknown) => {
        requests.push([endpoint, input]);
        return { id: 'pet-1' };
      },
    });

    assert.equal(agent.name, "Pet owner's desk");
    assert.equal(
      agent.instructions,
      'Use `catalog` and preserve ${literal} text.',
    );
    assert.deepEqual(Object.keys(agent.tools), ["owner's lookup"]);
    assert.equal(
      agent.tools["owner's lookup"].description,
      "Inspect the owner's `pet` and preserve ${literal} text.",
    );
    const output = await agent.tools["owner's lookup"].execute(
      { petId: 'pet-1' },
      { toolCallId: 'call-1', messages: [] },
    );
    assert.equal(output, '{"id":"pet-1"}');
    assert.deepEqual(requests, [['GET /pets/{petId}', { petId: 'pet-1' }]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
