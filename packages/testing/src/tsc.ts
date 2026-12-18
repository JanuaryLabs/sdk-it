import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import { dirname, join } from 'node:path';

/**
 * The TypeScript 7.1 compiler's `tsc` bin, the `bin.tsc` entry of the
 * `@typescript/native` alias's manifest, to run with `process.execPath`. The
 * root `typescript` package and `npx tsc` can be TypeScript 6.
 */
export function tscPath(): string {
  const path = findPackageJSON('@typescript/native', import.meta.url);
  assert.ok(path, '@typescript/native resolves from @sdk-it/testing');
  const manifest: unknown = JSON.parse(readFileSync(path, 'utf8'));
  assert.ok(
    typeof manifest === 'object' &&
      manifest !== null &&
      'bin' in manifest &&
      typeof manifest.bin === 'object' &&
      manifest.bin !== null &&
      'tsc' in manifest.bin &&
      typeof manifest.bin.tsc === 'string',
    `${path} declares no bin.tsc`,
  );
  return join(dirname(path), manifest.bin.tsc);
}
