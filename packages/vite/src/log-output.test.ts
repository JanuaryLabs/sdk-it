import { Command } from '@zukhruf/process';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { stripVTControlCharacters } from 'node:util';

import { workspaceDirectory } from '@sdk-it/testing';

const spec = JSON.stringify({
  openapi: '3.1.0',
  info: { title: 'Pets', version: '1.0.0' },
  paths: {
    '/pets': {
      get: {
        operationId: 'listPets',
        responses: { '200': { description: 'Pets' } },
      },
    },
  },
});

/** Runs `vite build` with the plugin in a new process with `env`, and returns its stdout. */
async function buildOutput(signal: AbortSignal, env: NodeJS.ProcessEnv) {
  await using directory = await workspaceDirectory('vite-log-output-');
  const app = directory.path;
  await writeFile(join(app, 'main.js'), '');
  await writeFile(join(app, 'openapi.json'), spec);
  await writeFile(
    join(app, 'build.mjs'),
    `import { join } from 'node:path';
import { build } from 'vite';
import sdkIt from '@sdk-it/vite';
const root = import.meta.dirname;
await build({
  configFile: false,
  root,
  logLevel: 'silent',
  build: { rolldownOptions: { input: join(root, 'main.js') }, write: false },
  plugins: [sdkIt.file('openapi.json', { name: 'Example', packageName: '@acme/example-client', output: join(root, 'sdk'), cleanup: false, readme: false })],
});
`,
  );
  const { exitCode, stdout, stderr } = await new Command(
    process.execPath,
    [join(app, 'build.mjs')],
    { env, clock: globalThis },
  ).run({ signal });
  assert.equal(exitCode, 0, stderr);
  return stdout;
}

test('a build logs its progress with a blue SDKIT prefix when colour is forced', async (t) => {
  const stdout = await buildOutput(t.signal, {
    ...process.env,
    FORCE_COLOR: '1',
  });

  assert.equal(
    stdout,
    '\u001b[34mSDKIT\u001b[39m: Generating SDK.\n' +
      '\u001b[34mSDKIT\u001b[39m: SDK generated successfully.\n',
  );
});

test('a build logs its progress as plain text when NO_COLOR is set', async (t) => {
  const { FORCE_COLOR: _forced, ...env } = process.env;

  const stdout = await buildOutput(t.signal, { ...env, NO_COLOR: '1' });

  assert.equal(
    stdout,
    'SDKIT: Generating SDK.\nSDKIT: SDK generated successfully.\n',
  );
});

test('the dev server logs a failed regeneration with its error to stderr', async (t) => {
  await using workspace = await workspaceDirectory('vite-log-output-');
  const app = workspace.path;
  const specPath = join(app, 'openapi.json');
  await writeFile(join(app, 'main.js'), '');
  await writeFile(specPath, spec);
  await writeFile(
    join(app, 'serve.mjs'),
    `import { join } from 'node:path';
import { createServer } from 'vite';
import sdkIt from '@sdk-it/vite';
const root = import.meta.dirname;
await createServer({
  configFile: false,
  root,
  cacheDir: join(root, '.vite'),
  logLevel: 'silent',
  server: { middlewareMode: true },
  plugins: [sdkIt.file('openapi.json', { name: 'Example', packageName: '@acme/example-client', output: join(root, 'sdk'), cleanup: false, readme: false })],
});
`,
  );
  await using server = await new Command(
    process.execPath,
    [join(app, 'serve.mjs')],
    { env: process.env, clock: globalThis },
  ).start({
    signal: t.signal,
    stderr: 'stream',
    ready: { line: /SDK generated successfully\.$/ },
  });

  await writeFile(specPath, '{"openapi": ');
  let stderr = '';
  for await (const chunk of server.stderr.setEncoding('utf8')) {
    stderr += stripVTControlCharacters(String(chunk));
    // The end of the server ends its stderr, which holds the whole report.
    if (stderr.includes('SDK generation failed.')) server.signal('SIGTERM');
  }

  assert.match(
    stderr,
    /^SDKIT: SDK generation failed\. DocumentParseError: [^]*\[cause\]: SyntaxError: /,
  );
});
