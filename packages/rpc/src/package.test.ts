import { Command } from '@zukhruf/process';
import { notInstalled } from '@zukhruf/testing/preload';
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('the package loads in a project without the TypeScript compiler installed', async (t) => {
  const result = await new Command(
    process.execPath,
    [
      '--import',
      notInstalled('typescript'),
      '--input-type=module',
      '--eval',
      "await import('@sdk-it/rpc'); console.log('loaded');",
    ],
    { env: process.env, clock: globalThis },
  ).run({ signal: t.signal });

  assert.equal(result.exitCode, 0, result.stderr);
  assert.strictEqual(result.stdout.trim(), 'loaded');
});
