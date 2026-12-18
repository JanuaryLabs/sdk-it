import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The TypeScript 7.1 compiler's `tsc` bin, the `bin.tsc` entry of the
 * `@typescript/native` alias's manifest, to run with `process.execPath`. The
 * root `typescript` package and `npx tsc` can be TypeScript 6. The manifest is
 * resolved through the package's own `./package.json` export, which Bun reads
 * too: the e2e suite loads this package under Bun, which has no
 * `module.findPackageJSON`.
 */
export function tscPath(): string {
  const path = fileURLToPath(
    import.meta.resolve('@typescript/native/package.json'),
  );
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
