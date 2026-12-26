import { Command } from '@zukhruf/process';
import { notInstalled } from '@zukhruf/testing/preload';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import { test } from 'node:test';
import z from 'zod';

const packageManifest = z.object({
  peerDependenciesMeta: z.record(
    z.string(),
    z.object({ optional: z.boolean() }),
  ),
});

test('@sdk-it/hono/runtime does not require compiler dependencies', async () => {
  const peersMeta = (packageName: string) => {
    const path = findPackageJSON(packageName, import.meta.url);
    if (path === undefined) {
      throw new Error(`${packageName} does not resolve from this test`);
    }
    return packageManifest.parse(JSON.parse(readFileSync(path, 'utf8')))
      .peerDependenciesMeta;
  };

  assert.equal(
    typeof (await import('@sdk-it/hono/runtime')).validate,
    'function',
  );
  const hono = peersMeta('@sdk-it/hono');
  assert.equal(hono['@typescript/native']?.optional, true);
  const core = peersMeta('@sdk-it/core');
  assert.equal(core['@typescript/native']?.optional, true);
  assert.equal(core['openapi3-ts']?.optional, true);
});

test('@sdk-it/hono/runtime and @sdk-it/core load without the TypeScript compiler', async (t) => {
  const result = await new Command(
    process.execPath,
    [
      '--import',
      notInstalled('typescript', '@typescript/native'),
      '--input-type=module',
      '-e',
      "await import('@sdk-it/hono/runtime'); await import('@sdk-it/core');",
    ],
    { env: process.env, clock: globalThis },
  ).run({ signal: t.signal });

  assert.equal(result.exitCode, 0, result.stderr);
});
