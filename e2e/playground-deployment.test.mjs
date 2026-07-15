import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

test('builds a credential-free playground artifact with the requested base path', async () => {
  const outputDirectory = await mkdtemp(
    path.join(tmpdir(), 'sdk-it-playground-'),
  );

  try {
    await execFileAsync(
      'docker',
      [
        'buildx',
        'build',
        '--file',
        'packages/apiref/Dockerfile',
        '--target',
        'artifact',
        '--build-arg',
        'BASE=release-test',
        '--build-arg',
        'SPEC=/app/e2e/fixtures/playground-openapi.json',
        '--output',
        `type=local,dest=${outputDirectory}`,
        '.',
      ],
      {
        cwd: repositoryRoot,
        maxBuffer: 10 * 1024 * 1024,
      },
    );

    const index = await readFile(
      path.join(outputDirectory, 'index.html'),
      'utf8',
    );
    assert.match(index, /\/apiref\/release-test\//);
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
});
