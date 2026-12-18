import type { Hono } from 'hono';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { analysisWorkspace, typecheck } from '@sdk-it/testing';
import { generate } from '@sdk-it/typescript';

async function prove(
  route: string,
  urls: [string, ...string[]],
  consumer: string,
) {
  await using dir = await analysisWorkspace('intersection-objects-', {
    'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
${route}
`,
  });
  const { app }: { app: Hono } = await import(
    pathToFileURL(join(dir.path, 'route.ts')).href
  );
  const responses = await Promise.all(
    urls.map(async (url) => (await app.request(url)).json()),
  );
  using project = openAnalysisProject(dir.tsconfig);
  const spec = JSON.parse(
    JSON.stringify(await analyze(project, { responseAnalyzer })),
  );
  const path = new URL(urls[0], 'http://x').pathname;
  const schema =
    spec.paths[path].get.responses['200'].content['application/json'].schema;
  const output = join(dir.path, 'client');
  await generate(
    {
      openapi: '3.1.0',
      info: { title: 'Literals', version: '1.0.0' },
      paths: spec.paths,
      components: spec.components,
    },
    {
      output,
      name: 'Literals',
      packageName: '@acme/sdk',
      readme: false,
      mode: 'full',
    },
  );
  const configPath = join(output, 'tsconfig.json');
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  config.compilerOptions.strict = true;
  await writeFile(configPath, JSON.stringify(config));
  const consumerPath = join(output, 'src', 'consumer.ts');
  await writeFile(
    consumerPath,
    `import { createLiterals } from './index.ts';
const client = createLiterals({ baseUrl: 'https://example.test' });
${consumer}
`,
  );
  const { diagnostics } = typecheck(configPath);
  return { responses, schema, diagnostics };
}

test('an intersection of object types documents one object with every member property', async () => {
  const { responses, schema, diagnostics } = await prove(
    `type Change = { type: 'created'; data: { id: string } };
type Event = Change & { cursor: string; createdAt: string };
function events(): Event[] {
  return [{ type: 'created', data: { id: '1' }, cursor: 'c1', createdAt: '2026-12-06' }];
}
app.get('/events', validate(() => ({})), (c) => c.json(events()));`,
    ['/events'],
    `const value = await client.request('GET /events', {});
const cursors: string[] = value.map((event) => event.cursor);
const ids: string[] = value.map((event) => event.data.id);
void [cursors, ids];`,
  );

  assert.deepEqual(responses, [
    [
      {
        type: 'created',
        data: { id: '1' },
        cursor: 'c1',
        createdAt: '2026-12-06',
      },
    ],
  ]);
  assert.deepEqual(
    { schema, diagnostics },
    {
      schema: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            createdAt: { type: 'string' },
            cursor: { type: 'string' },
            data: {
              type: 'object',
              properties: { id: { type: 'string' } },
              required: ['id'],
              additionalProperties: false,
            },
            type: { enum: ['created'], type: 'string' },
          },
          required: ['createdAt', 'cursor', 'data', 'type'],
          additionalProperties: false,
        },
      },
      diagnostics: [],
    },
  );
});

test('an intersection with an interface documents one object with every member property', async () => {
  const { responses, schema, diagnostics } = await prove(
    `interface Change { type: 'created'; data: { id: string } }
type Event = Change & { cursor: string; createdAt: string };
function events(): Event[] {
  return [{ type: 'created', data: { id: '1' }, cursor: 'c1', createdAt: '2026-12-06' }];
}
app.get('/events', validate(() => ({})), (c) => c.json(events()));`,
    ['/events'],
    `const value = await client.request('GET /events', {});
const cursors: string[] = value.map((event) => event.cursor);
const ids: string[] = value.map((event) => event.data.id);
void [cursors, ids];`,
  );

  assert.deepEqual(responses, [
    [
      {
        type: 'created',
        data: { id: '1' },
        cursor: 'c1',
        createdAt: '2026-12-06',
      },
    ],
  ]);
  assert.deepEqual(
    { schema, diagnostics },
    {
      schema: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            createdAt: { type: 'string' },
            cursor: { type: 'string' },
            data: {
              type: 'object',
              properties: { id: { type: 'string' } },
              required: ['id'],
              additionalProperties: false,
            },
            type: { enum: ['created'], type: 'string' },
          },
          required: ['createdAt', 'cursor', 'data', 'type'],
          additionalProperties: false,
        },
      },
      diagnostics: [],
    },
  );
});

test('a union intersected with an object documents each member merged with the object', async () => {
  const { responses, schema, diagnostics } = await prove(
    `type Change = { type: 'created'; data: { id: string } } | { type: 'deleted'; id: string };
type Event = Change & { cursor: string };
function events(): Event[] {
  return [{ type: 'created', data: { id: '1' }, cursor: 'c1' }, { type: 'deleted', id: '2', cursor: 'c2' }];
}
app.get('/events', validate(() => ({})), (c) => c.json(events()));`,
    ['/events'],
    `const value = await client.request('GET /events', {});
const cursors: string[] = value.map((event) => event.cursor);
void cursors;`,
  );

  assert.deepEqual(responses, [
    [
      { type: 'created', data: { id: '1' }, cursor: 'c1' },
      { type: 'deleted', id: '2', cursor: 'c2' },
    ],
  ]);
  assert.deepEqual(
    { schema, diagnostics },
    {
      schema: {
        type: 'array',
        items: {
          anyOf: [
            {
              type: 'object',
              properties: {
                cursor: { type: 'string' },
                data: {
                  type: 'object',
                  properties: { id: { type: 'string' } },
                  required: ['id'],
                  additionalProperties: false,
                },
                type: { enum: ['created'], type: 'string' },
              },
              required: ['cursor', 'data', 'type'],
              additionalProperties: false,
            },
            {
              type: 'object',
              properties: {
                cursor: { type: 'string' },
                id: { type: 'string' },
                type: { enum: ['deleted'], type: 'string' },
              },
              required: ['cursor', 'id', 'type'],
              additionalProperties: false,
            },
          ],
        },
      },
      diagnostics: [],
    },
  );
});
