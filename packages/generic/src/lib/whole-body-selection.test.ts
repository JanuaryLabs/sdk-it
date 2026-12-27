import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import {
  type AnalysisWorkspace,
  analysisWorkspace,
  analyzedDocument,
  loadGeneratedModule,
  typecheck,
} from '@sdk-it/testing';
import { generate } from '@sdk-it/typescript';

const routes = `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/**
 * @openapi updateSchedule
 * @tags schedules
 */
app.patch('/schedules/:taskId', validate('application/json', (payload) => ({
  taskId: { select: payload.params.taskId, against: z.string() },
  body: { select: payload.body, against: z.object({ name: z.string(), cron: z.string().optional() }) },
})), (c) => {
  return c.json({ name: c.var.input.body.name });
});

/**
 * @openapi createSchedule
 * @tags schedules
 */
app.post('/schedules', validate('application/json', (payload) => ({
  body: { select: payload.body, against: z.object({ name: z.string() }) },
  idempotencyKey: { select: payload.headers['idempotency-key'], against: z.string() },
})), (c) => {
  return c.json({ name: c.var.input.body.name });
});

/**
 * @openapi writeLogs
 * @tags logs
 */
app.post('/logs', validate('application/json', (payload) => ({
  batch: { select: payload.body, against: z.array(z.object({ level: z.string(), message: z.string() })) },
})), (c) => {
  return c.json({ count: c.var.input.batch.length });
});
`;

function workspace() {
  return analysisWorkspace('whole-body-', { 'route.ts': routes });
}

async function generateClient(dir: AnalysisWorkspace) {
  using project = openAnalysisProject(dir.tsconfig);
  const { paths, components } = await analyze(project, { responseAnalyzer });
  const output = join(dir.path, 'client');
  await generate(
    {
      openapi: '3.1.0',
      info: { title: 'Schedules', version: '1.0.0' },
      paths,
      components,
    },
    {
      output,
      name: 'Schedules',
      packageName: '@acme/sdk',
      readme: false,
      mode: 'full',
    },
  );
  return output;
}

test('a whole-body selection documents the selected schema as the request body', async () => {
  const document = await analyzedDocument({ 'route.ts': routes }, (project) =>
    analyze(project, { responseAnalyzer }),
  );

  const update = document.operation('PATCH /schedules/{taskId}');
  assert.deepStrictEqual(update.parameters, [
    {
      in: 'path',
      name: 'taskId',
      required: true,
      schema: { type: 'string' },
    },
  ]);
  assert.deepStrictEqual(update.requestBody, {
    required: true,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            cron: { type: 'string' },
          },
          required: ['name'],
        },
      },
    },
  });

  assert.deepStrictEqual(document.operation('POST /logs').requestBody, {
    required: true,
    content: {
      'application/json': {
        schema: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              level: { type: 'string' },
              message: { type: 'string' },
            },
            required: ['level', 'message'],
          },
        },
      },
    },
  });

  assert.deepStrictEqual(document.operation('POST /schedules').parameters, [
    {
      in: 'header',
      name: 'idempotency-key',
      required: true,
      schema: { type: 'string' },
    },
  ]);
});

test('the generated client takes a whole-body selection as its body fields, or $body for an array', async () => {
  await using dir = await workspace();
  const output = await generateClient(dir);
  const configPath = join(output, 'tsconfig.json');
  const consumerPath = join(output, 'src', 'consumer.ts');
  await writeFile(
    consumerPath,
    `import { createSchedules } from './index.ts';
const client = createSchedules({ baseUrl: 'https://example.test' });
await client.request('PATCH /schedules/{taskId}', { taskId: 't1', name: 'nightly' });
await client.request('PATCH /schedules/{taskId}', {
  taskId: 't1', name: 'nightly', cron: '0 0 * * *',
});
// @ts-expect-error name is required by the body schema.
await client.request('PATCH /schedules/{taskId}', { taskId: 't1' });
await client.request('POST /schedules', { name: 'nightly', 'idempotency-key': 'k1' });
// @ts-expect-error the idempotency-key header is required.
await client.request('POST /schedules', { name: 'nightly' });
await client.request('POST /logs', { $body: [{ level: 'info', message: 'hi' }] });
// @ts-expect-error each log entry needs a message.
await client.request('POST /logs', { $body: [{ level: 'info' }] });
`,
  );

  const { files, diagnostics } = typecheck(configPath);

  assert.ok(files.includes(consumerPath));
  assert.deepEqual(diagnostics, []);
});

test('the generated client sends a whole-body selection as the request body', async () => {
  await using dir = await workspace();
  const output = await generateClient(dir);
  const sdk = await loadGeneratedModule(join(output, 'src/index.ts'));
  const requests: Request[] = [];
  const client = sdk.createClient('createSchedules', {
    baseUrl: 'https://example.test',
    fetch: async (request: Request) => {
      requests.push(request.clone());
      return Response.json({ name: 'nightly', count: 1 });
    },
  });

  await client.request('PATCH /schedules/{taskId}', {
    taskId: 't1',
    name: 'nightly',
  });
  await client.request('POST /schedules', {
    name: 'nightly',
    'idempotency-key': 'k1',
  });
  await client.request('POST /logs', {
    $body: [{ level: 'info', message: 'hi' }],
  });

  const sent = await Promise.all(
    requests.map(async (request) => {
      const body: unknown = await request.json();
      const idempotencyKey = request.headers.get('idempotency-key');
      return { url: request.url, idempotencyKey, body };
    }),
  );
  assert.deepStrictEqual(sent, [
    {
      url: 'https://example.test/schedules/t1',
      idempotencyKey: null,
      body: { name: 'nightly' },
    },
    {
      url: 'https://example.test/schedules',
      idempotencyKey: 'k1',
      body: { name: 'nightly' },
    },
    {
      url: 'https://example.test/logs',
      idempotencyKey: null,
      body: [{ level: 'info', message: 'hi' }],
    },
  ]);
});
