import { Command } from '@zukhruf/process';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { DerivedDocument } from '@sdk-it/content-mapper';
import { workspaceDirectory } from '@sdk-it/testing';

const nxBin = join(
  dirname(fileURLToPath(import.meta.resolve('nx/package.json'))),
  'dist/bin/nx.js',
);

function route(path: string) {
  return `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/** @openapi listBooks */
app.get('${path}', validate(() => ({})), (c) =>
  c.json([{ id: 'b1', title: 'Type Systems' }]),
);
`;
}

/**
 * An Nx workspace whose sync.globalGenerators names @sdk-it/nx:openapi-sync:
 * the project backend with its openapi.ts, and the project web, whose
 * tsconfig.app.json derives src/backend.openapi from it. The committed
 * document starts as `{}`.
 */
async function writeWorkspace(root: string) {
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'library', private: true }),
    'nx.json': JSON.stringify({
      sync: { globalGenerators: ['@sdk-it/nx:openapi-sync'] },
    }),
    'backend/project.json': JSON.stringify({ name: 'backend' }),
    'backend/tsconfig.json': JSON.stringify({
      compilerOptions: {
        module: 'esnext',
        moduleResolution: 'bundler',
        strict: true,
        skipLibCheck: true,
        noEmit: true,
      },
      include: ['src/**/*.ts'],
    }),
    'backend/src/app.ts': route('/books'),
    'backend/openapi.ts': `import { defineOpenApi } from '@sdk-it/openapi';

export default defineOpenApi({
  tsconfig: new URL('./tsconfig.json', import.meta.url),
  document: { openapi: '3.1.0', info: { title: 'Library', version: '1.0.0' } },
});
`,
    'web/project.json': JSON.stringify({ name: 'web' }),
    'web/tsconfig.app.json': JSON.stringify({
      compilerOptions: { module: 'nodenext', strict: true, noEmit: true },
      contentMappers: [
        {
          package: '@sdk-it/content-mapper',
          options: {
            derived: { 'src/backend.openapi': '../backend/openapi.ts' },
          },
        },
      ],
      include: ['src/**/*.ts', 'src/backend.openapi'],
    }),
    'web/src/backend.openapi': '{}\n',
  };
  for (const [file, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), content);
  }
}

function nx(signal: AbortSignal, root: string, ...args: string[]) {
  return new Command(process.execPath, [nxBin, ...args], {
    env: {
      ...process.env,
      NX_WORKSPACE_ROOT_PATH: root,
      // Each workspace keeps its own project graph and cache, even when the
      // runner's environment names shared ones and the tests of this file run
      // at the same time.
      NX_CACHE_DIRECTORY: join(root, '.nx/cache'),
      NX_WORKSPACE_DATA_DIRECTORY: join(root, '.nx/workspace-data'),
      NX_DAEMON: 'false',
      NX_NO_CLOUD: 'true',
      CI: 'true',
    },
    clock: globalThis,
  }).run({ signal });
}

test("nx sync writes each stale derived document a project's tsconfig declares, with the bytes its backend derives", async (t) => {
  await using workspace = await workspaceDirectory('nx-openapi-sync-');
  await writeWorkspace(workspace.path);

  const result = await nx(t.signal, workspace.path, 'sync');

  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  const [document] = await DerivedDocument.declaredBy(
    join(workspace.path, 'web/tsconfig.app.json'),
  );
  const derivation = await document?.derive();
  assert.equal(derivation?.kind, 'derived');
  assert.equal(
    await readFile(join(workspace.path, 'web/src/backend.openapi'), 'utf8'),
    derivation.text,
  );
});

test('nx sync writes the derived document of every project, two apps of one backend included', async (t) => {
  await using workspace = await workspaceDirectory('nx-openapi-sync-apps-');
  await writeWorkspace(workspace.path);
  await mkdir(join(workspace.path, 'admin/src'), { recursive: true });
  await writeFile(
    join(workspace.path, 'admin/project.json'),
    JSON.stringify({ name: 'admin' }),
  );
  await writeFile(
    join(workspace.path, 'admin/tsconfig.json'),
    JSON.stringify({
      compilerOptions: { module: 'nodenext', strict: true, noEmit: true },
      contentMappers: [
        {
          package: '@sdk-it/content-mapper',
          options: {
            derived: { 'src/backend.openapi': '../backend/openapi.ts' },
          },
        },
      ],
      include: ['src/**/*.ts', 'src/backend.openapi'],
    }),
  );
  await writeFile(join(workspace.path, 'admin/src/backend.openapi'), '{}\n');

  const result = await nx(t.signal, workspace.path, 'sync');

  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  const [document] = await DerivedDocument.declaredBy(
    join(workspace.path, 'web/tsconfig.app.json'),
  );
  const derivation = await document?.derive();
  assert.equal(derivation?.kind, 'derived');
  assert.equal(
    await readFile(join(workspace.path, 'web/src/backend.openapi'), 'utf8'),
    derivation.text,
  );
  assert.equal(
    await readFile(join(workspace.path, 'admin/src/backend.openapi'), 'utf8'),
    derivation.text,
  );
});

test('nx sync:check names a stale derived document and exits 1, and exits 0 once nx sync wrote it', async (t) => {
  await using workspace = await workspaceDirectory('nx-openapi-sync-check-');
  await writeWorkspace(workspace.path);

  const stale = await nx(t.signal, workspace.path, 'sync:check');
  await nx(t.signal, workspace.path, 'sync');
  const fresh = await nx(t.signal, workspace.path, 'sync:check');

  assert.equal(stale.exitCode, 1, stale.stdout + stale.stderr);
  assert.match(stale.stdout + stale.stderr, /web\/src\/backend\.openapi/);
  assert.equal(fresh.exitCode, 0, fresh.stdout + fresh.stderr);
});

test('a backend that does not analyze fails nx sync with the analysis message, naming the document', async (t) => {
  await using workspace = await workspaceDirectory('nx-openapi-sync-broken-');
  await writeWorkspace(workspace.path);
  await writeFile(
    join(workspace.path, 'backend/src/app.ts'),
    `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
import { missing } from './does-not-exist.ts';

export const app = new Hono();

/** @openapi listBooks */
app.get('/books', validate(() => ({})), (c) => c.json(missing));
`,
  );

  const result = await nx(t.signal, workspace.path, 'sync');

  assert.notEqual(result.exitCode, 0);
  const output = result.stdout + result.stderr;
  assert.match(output, /web\/src\/backend\.openapi/);
  assert.match(output, /does-not-exist/);
  assert.equal(
    await readFile(join(workspace.path, 'web/src/backend.openapi'), 'utf8'),
    '{}\n',
    'A document whose backend does not analyze is left as committed',
  );
});

/**
 * The Nx daemon's run of a global sync generator, twice in one process: the
 * daemon loads the generator module once and runs it through nx's own
 * runSyncGenerator after each project graph recompute (ADR 0002). Between the
 * runs it writes `edit` to `file`. It prints the document each run derived.
 */
const daemonRuns = `
import { writeFile } from 'node:fs/promises';
import { createProjectGraphAsync, readProjectsConfigurationFromProjectGraph } from 'nx/src/project-graph/project-graph.js';
import { FsTree } from 'nx/src/generators/tree.js';
import { runSyncGenerator } from 'nx/src/utils/sync-generators.js';

const [root, file, edit] = process.argv.slice(1);
async function run() {
  const { projects } = readProjectsConfigurationFromProjectGraph(await createProjectGraphAsync());
  const tree = new FsTree(root, false, 'daemon-like run');
  const result = await runSyncGenerator(tree, '@sdk-it/nx:openapi-sync', projects);
  if ('error' in result) throw new Error(result.error.message);
  return tree.read('web/src/backend.openapi', 'utf8');
}
const first = await run();
await writeFile(file, edit);
const second = await run();
process.stdout.write(JSON.stringify({ first, second }));
`;

function isDaemonRuns(
  value: unknown,
): value is { first: string; second: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'first' in value &&
    typeof value.first === 'string' &&
    'second' in value &&
    typeof value.second === 'string'
  );
}

function hasPaths(value: unknown): value is { paths: object } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'paths' in value &&
    typeof value.paths === 'object' &&
    value.paths !== null
  );
}

function documentPaths(text: string) {
  const document: unknown = JSON.parse(text);
  assert.ok(hasPaths(document), text);
  return Object.keys(document.paths);
}

test('the generator run again in one process, as the Nx daemon runs it, derives after a backend edit the document a fresh nx sync writes', async (t) => {
  await using workspace = await workspaceDirectory('nx-openapi-sync-daemon-');
  await writeWorkspace(workspace.path);
  const root = workspace.path;

  const daemon = await new Command(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      daemonRuns,
      root,
      join(root, 'backend/src/app.ts'),
      route('/shelves'),
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        NX_WORKSPACE_ROOT_PATH: root,
        NX_CACHE_DIRECTORY: join(root, '.nx/cache'),
        NX_WORKSPACE_DATA_DIRECTORY: join(root, '.nx/workspace-data'),
        NX_DAEMON: 'false',
        NX_NO_CLOUD: 'true',
      },
      clock: globalThis,
    },
  ).run({ signal: t.signal });
  const fresh = await nx(t.signal, root, 'sync');

  assert.equal(daemon.exitCode, 0, daemon.stdout + daemon.stderr);
  assert.equal(fresh.exitCode, 0, fresh.stdout + fresh.stderr);
  const runs: unknown = JSON.parse(daemon.stdout);
  assert.ok(isDaemonRuns(runs), daemon.stdout);
  assert.deepStrictEqual(documentPaths(runs.first), ['/books']);
  assert.equal(
    runs.second,
    await readFile(join(root, 'web/src/backend.openapi'), 'utf8'),
  );
  assert.deepStrictEqual(documentPaths(runs.second), ['/shelves']);
});
