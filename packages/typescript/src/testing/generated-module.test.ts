import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { OpenAPIObject } from 'openapi3-ts/oas31';

import {
  GeneratedModule,
  analysisWorkspace,
  loadGeneratedModule,
  typecheck,
} from '@sdk-it/testing';
import { renderModule } from '@sdk-it/typescript';

const rowsSpec: OpenAPIObject = {
  openapi: '3.1.0',
  info: { title: 'Rows', version: '1.0.0' },
  servers: [{ url: 'https://rows.test' }],
  paths: {
    '/rows': {
      post: {
        operationId: 'createRow',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { value: { type: 'integer' } },
                required: ['value'],
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'The row',
            content: { 'application/json': { schema: { type: 'object' } } },
          },
          '404': {
            description: 'No table',
            content: { 'application/json': { schema: { type: 'object' } } },
          },
        },
      },
    },
  },
};

/** The SDK that renderModule generates from `rowsSpec`, loaded. */
async function rowsSdk() {
  const { text } = await renderModule(rowsSpec, { name: 'Rows' });
  await using workspace = await analysisWorkspace('generated-module-', {
    'rows.ts': text,
  });
  return await loadGeneratedModule(join(workspace.path, 'rows.ts'));
}

test('a schema parses as the generated module declares it', async () => {
  const sdk = await rowsSdk();

  const schema = sdk.schema('createRowSchema');

  assert.deepEqual(schema.parse({ value: 1 }), { value: 1 });
  assert.equal(schema.safeParse({ value: 'one' }).success, false);
});

test('a client is built by its factory, or is the default one the module exports', async () => {
  const sdk = await rowsSdk();
  const settings = {
    baseUrl: 'https://other.test',
    fetch: async (request: Request) =>
      Response.json({ url: request.url, body: await request.text() }),
  };

  const built = sdk.createClient('createRows', settings);
  const exported = sdk.client('rows');
  const prepared = await exported.prepare('POST /rows', { value: 2 });
  exported.setOptions({ fetch: settings.fetch });

  assert.equal(prepared.url.href, 'https://rows.test/rows');
  assert.equal(prepared.init.method, 'POST');
  assert.deepEqual(await built.request('POST /rows', { value: 1 }), {
    url: 'https://other.test/rows',
    body: '{"value":1}',
  });
  assert.deepEqual(await exported.request('POST /rows', { value: 3 }), {
    url: 'https://rows.test/rows',
    body: '{"value":3}',
  });
});

test('a status error class narrows what a client rejects with', async () => {
  const sdk = await rowsSdk();
  const client = sdk.createClient('createRows', {
    fetch: async () => Response.json({ reason: 'dropped' }, { status: 404 }),
  });

  const error = await client
    .request('POST /rows', { value: 1 })
    .catch((reason: unknown) => reason);

  assert.ok(error instanceof sdk.errorClass('NotFound'));
  assert.ok(error instanceof sdk.errorClass('APIError'));
  assert.equal(error.status, 404);
  assert.deepEqual(error.data, { reason: 'dropped' });
  assert.equal(
    error.message,
    'Request failed with status code 404: {"reason":"dropped"}',
  );
});

test('a value, its keys and a schema are read inside an export', async () => {
  const sdk = await rowsSdk();
  const agents = new GeneratedModule('agents.ts', {
    rows: {
      id: 'Rows',
      tools: { createRow: { inputSchema: sdk.schema('createRowSchema') } },
    },
  });

  assert.deepEqual(sdk.value('servers'), ['https://rows.test']);
  assert.equal(agents.value('rows', 'id'), 'Rows');
  assert.deepEqual(agents.keys(), ['rows']);
  assert.deepEqual(agents.keys('rows', 'tools'), ['createRow']);
  assert.equal(
    agents
      .schema('rows', 'tools', 'createRow', 'inputSchema')
      .safeParse({ value: 1 }).success,
    true,
  );
});

test('a function gets the arguments and gives its result', async () => {
  await using workspace = await analysisWorkspace('generated-module-call-', {
    'consumer.ts':
      'export async function exercise(origin: string, limit: number) { return `${origin}/${limit}`; }',
  });
  const consumer = await loadGeneratedModule(
    join(workspace.path, 'consumer.ts'),
  );

  assert.equal(
    await consumer.call('exercise', 'https://rows.test', 5),
    'https://rows.test/5',
  );
});

test('a read fails when the module lacks the export', async () => {
  const sdk = await rowsSdk();
  const missing = {
    name: 'AssertionError',
    message: /^rowz of .*rows\.ts is not there$/,
  };

  assert.throws(() => sdk.value('rowz'), missing);
  assert.throws(() => sdk.keys('rowz'), missing);
  assert.throws(() => sdk.schema('rowz'), missing);
  assert.throws(() => sdk.call('rowz'), missing);
  assert.throws(() => sdk.client('rowz'), missing);
  assert.throws(() => sdk.createClient('rowz', {}), missing);
  assert.throws(() => sdk.errorClass('rowz'), missing);
});

test('a read fails when the export is another kind of thing', async () => {
  const sdk = await rowsSdk();
  const duck = new GeneratedModule('duck.ts', {
    schema: { parse: () => ({}), safeParse: () => ({ success: true }) },
    client: { request: async () => null },
    create: () => ({ request: async () => null }),
  });

  assert.throws(() => sdk.keys('createRows'), /is not an object$/);
  assert.throws(() => sdk.schema('createRows'), /is not a zod schema$/);
  assert.throws(() => duck.schema('schema'), /is not a zod schema$/);
  assert.throws(() => sdk.call('servers'), /is not a function$/);
  assert.throws(() => sdk.client('servers'), /is not a client$/);
  assert.throws(() => duck.client('client'), /is not a client$/);
  assert.throws(
    () => duck.createClient('create', {}),
    /does not return a client$/,
  );
  // An error, but of the input: it has no status.
  assert.throws(
    () => sdk.errorClass('ParseError'),
    /is not a status error class$/,
  );
  // A status class, but of a response that is ok.
  assert.throws(() => sdk.errorClass('Ok'), /is not a status error class$/);
});

test('a generated client and its status errors have the types this package declares', async () => {
  const { text } = await renderModule(rowsSpec, { name: 'Rows' });
  await using workspace = await analysisWorkspace('generated-module-types-', {
    'rows.ts': text,
    'consumer.ts': `import type { GeneratedClient, StatusErrorClass } from '@sdk-it/testing';
import { APIError, NotFound, createRows } from './rows.ts';
const rows = createRows({});
export const client: GeneratedClient = rows;
export const classes: StatusErrorClass[] = [APIError, NotFound];

type Declared = Parameters<GeneratedClient['request' | 'prepare']>[2];
type Request = Parameters<typeof rows.request>[2];
type Prepare = Parameters<typeof rows.prepare>[2];
export const taken = (options: Declared): Request & Prepare => options;
export const declared = (options: Request | Prepare): Declared => options;

await client.request('POST /rows', { value: 1 }, { headers: [['x-a', '1']] });
await client.prepare('POST /rows', { value: 1 }, { headers: { 'x-a': '1' } });
`,
  });

  const { files, diagnostics } = typecheck(workspace.tsconfig);

  assert.ok(files.some((file) => file.endsWith('/testing/dist/index.d.ts')));
  assert.deepEqual(diagnostics, []);
});

test('a value and a schema are not read without a name', async () => {
  await using workspace = await analysisWorkspace('generated-module-names-', {
    'consumer.ts': `import { GeneratedModule } from '@sdk-it/testing';
const sdk = new GeneratedModule('rows.ts', {});
sdk.keys();
// @ts-expect-error a value is read by the name of its export.
sdk.value();
// @ts-expect-error a schema is read by the name of its export.
sdk.schema();
`,
  });

  assert.deepEqual(typecheck(workspace.tsconfig).diagnostics, []);
});
