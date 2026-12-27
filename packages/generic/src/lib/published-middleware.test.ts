import { Hono } from 'hono';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire, findPackageJSON } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { valueAtPointer } from '@sdk-it/core/json-pointer.js';
import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import {
  AnalyzedDocument,
  analysisWorkspace,
  loadGeneratedModule,
  typecheck,
} from '@sdk-it/testing';
import { generate } from '@sdk-it/typescript';

test('published middleware preserves source error responses through client generation', async () => {
  await using dir = await analysisWorkspace('published-middleware-', {
    'route.ts': `import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ message: error.message, cause: error.cause }, error.status);
  throw error;
});
/** @openapi createItem */
app.post('/items', validate('application/json', (payload) => ({
  name: { select: payload.body.name, against: z.string() },
})), (c) => { return c.json({ name: c.var.input.name }); });
`,
  });
  const manifest = findPackageJSON('@sdk-it/hono', import.meta.url);
  if (manifest === undefined) {
    throw new Error('@sdk-it/hono does not resolve from this test');
  }
  const packageRoot = dirname(manifest);
  const installed = join(dir.path, 'node_modules/@sdk-it/hono');
  // npm pack prints only the tarball's file name on stdout; its --json shape differs between npm 11 and 12.
  const tarball = execFileSync(
    'npm',
    ['pack', packageRoot, '--ignore-scripts', '--pack-destination', dir.path],
    {
      encoding: 'utf8',
      env: { ...process.env, npm_config_cache: join(dir.path, 'npm-cache') },
    },
  ).trim();
  // Install the published bytes: the tarball's single `package/` root becomes the package folder.
  await mkdir(installed, { recursive: true });
  execFileSync('tar', [
    '-xzf',
    join(dir.path, tarball),
    '-C',
    installed,
    '--strip-components=1',
  ]);
  assert.equal(
    createRequire(join(dir.path, 'route.ts')).resolve('@sdk-it/hono/runtime'),
    join(installed, 'dist/lib/runtime/index.js'),
  );
  const route = await loadGeneratedModule(join(dir.path, 'route.ts'));
  const app = route.value('app');
  assert.ok(app instanceof Hono, 'route.ts exports its Hono app');
  const send = async (contentType: string, body: string) => {
    const response = await app.request('/items', {
      method: 'POST',
      headers: { 'content-type': contentType },
      body,
    });
    const payload: unknown = await response.json();
    return { status: response.status, payload };
  };
  assert.deepEqual(await send('application/json', '{"name":"Ada"}'), {
    status: 200,
    payload: { name: 'Ada' },
  });
  const refusals = [];
  for (const [contentType, body] of [
    ['application/json', '{'],
    ['application/json', 'null'],
    ['application/json', '{"name":1}'],
    ['text/plain', 'Ada'],
    ['', ''],
  ] as const) {
    const { status, payload } = await send(contentType, body);
    refusals.push({
      status,
      code: valueAtPointer(payload, ['cause', 'code']),
      detail: typeof valueAtPointer(payload, ['cause', 'detail']),
      details: valueAtPointer(payload, ['cause', 'details']),
    });
  }
  const explained = { detail: 'string', details: undefined };
  assert.deepEqual(refusals, [
    { status: 400, code: 'api/invalid-json', ...explained },
    { status: 400, code: 'api/invalid-body', ...explained },
    { status: 400, code: 'api/validation-failed', ...explained },
    { status: 415, code: 'api/unsupported-media-type', ...explained },
    { status: 415, code: 'api/unsupported-media-type', ...explained },
  ]);
  const configPath = dir.tsconfig;
  const compilerOptions = {
    target: 'ESNext',
    module: 'ESNext',
    moduleResolution: 'bundler',
    strict: true,
    skipLibCheck: true,
    customConditions: ['consumer-condition'],
  };
  const analyzeRoute = async (paths: Record<string, string[]>) => {
    await writeFile(
      configPath,
      JSON.stringify({
        compilerOptions: { ...compilerOptions, paths },
        include: ['route.ts'],
      }),
    );
    using project = openAnalysisProject(configPath);
    return await analyze(project, { responseAnalyzer });
  };
  const source = await analyzeRoute({
    '@sdk-it/hono/runtime': [join(packageRoot, 'src/lib/runtime/index.ts')],
  });
  const published = await analyzeRoute({});
  using project = openAnalysisProject(configPath);
  assert.deepEqual(project.program.getCompilerOptions().customConditions, [
    '@sdk-it/source',
    'consumer-condition',
  ]);
  assert.deepEqual(new AnalyzedDocument(published).statuses('POST /items'), [
    '200',
    '400',
    '415',
  ]);
  assert.deepEqual(published, source);
  const resolvedByNode = [];
  for (const module of ['Node16', 'NodeNext']) {
    await writeFile(
      configPath,
      JSON.stringify({
        compilerOptions: {
          ...compilerOptions,
          module,
          moduleResolution: module,
        },
        include: ['route.ts'],
      }),
    );
    using project = openAnalysisProject(configPath);
    resolvedByNode.push(await analyze(project, { responseAnalyzer }));
  }
  assert.deepEqual(resolvedByNode, [source, source]);

  // Ordinary consumers still compile against declarations, and execute built JS.
  const consumer = typecheck(configPath);
  assert.ok(
    consumer.files.includes(join(installed, 'dist/lib/runtime/validator.d.ts')),
  );
  assert.equal(
    consumer.files.includes(join(installed, 'src/lib/runtime/validator.ts')),
    false,
  );
  assert.deepEqual(consumer.diagnostics, []);

  const output = join(dir.path, 'client');
  await generate(
    {
      openapi: '3.1.0',
      info: { title: 'Items', version: '1.0.0' },
      paths: published.paths,
      components: published.components,
    },
    {
      output,
      name: 'Items',
      packageName: '@acme/sdk',
      readme: false,
      mode: 'full',
    },
  );
  const sdk = await loadGeneratedModule(join(output, 'src/index.ts'));
  const requestSentAs = (contentType: string, body: string) =>
    sdk
      .createClient('createItems', {
        baseUrl: 'http://localhost',
        fetch: (request: Request) =>
          app.fetch(
            new Request(request, {
              headers: { 'content-type': contentType },
              body,
            }),
          ),
      })
      .request('POST /items', { name: 'Ada' });
  await assert.rejects(
    requestSentAs('application/json', '{'),
    sdk.errorClass('BadRequest'),
  );
  await assert.rejects(
    requestSentAs('text/plain', 'Ada'),
    sdk.errorClass('UnsupportedMediaType'),
  );
  await writeFile(
    join(output, 'src/consumer.ts'),
    `import type { ItemsEndpoints } from './index.ts';
type ErrorResponse = Extract<ItemsEndpoints['POST /items']['error'], { status: number }>;
const statuses: ErrorResponse['status'][] = [400, 415];
function describe(error: ErrorResponse): string {
  return error.data.cause.detail;
}
void [statuses, describe];
`,
  );
  assert.deepEqual(typecheck(join(output, 'tsconfig.json')).diagnostics, []);
});
