import { TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';
import { type Tool, asSchema } from 'ai';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { OpenAPIObject, SchemaObject } from 'openapi3-ts/oas31';

import { rpc, toAgents } from '@sdk-it/rpc';

const note: SchemaObject = {
  type: 'object',
  properties: { title: { type: 'string' } },
  required: ['title'],
};
const binary: SchemaObject = { type: 'string', format: 'binary' };

function notesSpec(
  content: Record<string, { schema?: SchemaObject }>,
): OpenAPIObject {
  return {
    openapi: '3.1.0',
    info: { title: 'Notes', version: '1.0.0' },
    servers: [{ url: 'https://api.test' }],
    tags: [{ name: 'notes' }],
    paths: {
      '/notes': {
        post: {
          operationId: 'createNote',
          tags: ['notes'],
          requestBody: { required: true, content },
          responses: { '204': { description: 'Created' } },
        },
      },
    },
  };
}

/** Writes `spec` to a file in `directory` and returns its path. */
async function specFile(directory: string, spec: OpenAPIObject) {
  const path = join(directory, 'openapi.json');
  await writeFile(path, JSON.stringify(spec));
  return path;
}

function capture() {
  const sent: Request[] = [];
  return {
    sent,
    fetch: async (request: Request) => {
      sent.push(request);
      return new Response(null, { status: 204 });
    },
  };
}

const singleBodies = [
  ...(
    [
      ['text/plain', { type: 'string' }],
      ['text/csv', { type: 'string' }],
      ['text/json', note],
      ['application/xml', note],
      ['text/xml', note],
      ['application/atom+xml', note],
    ] as const
  ).map(([media, schema]) => ({
    media,
    schema,
    input: () => ({ $body: '<note>hi</note>' }),
    body: '<note>hi</note>',
  })),
  ...(['application/vnd.api+json'] as const).map((media) => ({
    media,
    schema: note,
    input: () => ({ title: 'Groceries' }),
    body: '{"title":"Groceries"}',
  })),
  ...(
    [
      ['application/octet-stream', binary],
      ['image/png', undefined],
      ['application/pdf', binary],
    ] as const
  ).map(([media, schema]) => ({
    media,
    schema,
    input: () => ({ $body: new Blob(['bytes']) }),
    body: 'bytes',
  })),
];

void test.each(singleBodies, ({ media, schema, input, body }) =>
  test(`rpc sends a ${media} request body unchanged with its media type`, async () => {
    await using directory = await new TemporaryFiles().directory(
      'rpc-request-encoding-',
    );
    const { sent, fetch } = capture();
    const client = await rpc(
      await specFile(
        directory.path,
        notesSpec({ [media]: schema ? { schema } : {} }),
      ),
      { fetch },
    );

    await client.request('POST /notes', input());

    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.method, 'POST');
    assert.equal(sent[0].url, 'https://api.test/notes');
    assert.equal(sent[0].headers.get('content-type'), media);
    assert.equal(await sent[0].text(), body);
  }),
);

const everyEncoding = {
  'multipart/form-data': {
    schema: {
      type: 'object',
      properties: { title: { type: 'string' }, file: binary },
      required: ['file'],
    },
  },
  'application/x-www-form-urlencoded': { schema: note },
  'text/plain': { schema: { type: 'string' } },
  'application/json': { schema: note },
  'application/vnd.api+json': {
    schema: { type: 'object', properties: { other: { type: 'string' } } },
  },
  'application/xml': { schema: note },
  'application/octet-stream': { schema: binary },
} satisfies Record<string, { schema: SchemaObject }>;

test('rpc sends each encoding of an operation through its own key, the preferred one unprefixed', async () => {
  await using directory = await new TemporaryFiles().directory(
    'rpc-request-variants-',
  );
  const { sent, fetch } = capture();
  const client = await rpc(
    await specFile(directory.path, notesSpec(everyEncoding)),
    { fetch },
  );

  await client.request('POST /notes', { title: 'json' });
  await client.request('urlencoded POST /notes', { title: 'form' });
  await client.request('formdata POST /notes', {
    title: 'upload',
    file: new Blob(['bytes']),
  });
  await client.request('text POST /notes', { $body: 'plain' });
  await client.request('binary POST /notes', { $body: new Blob(['raw']) });

  assert.deepEqual(Object.keys(client.schemas), [
    'POST /notes',
    'urlencoded POST /notes',
    'formdata POST /notes',
    'text POST /notes',
    'binary POST /notes',
  ]);
  assert.deepEqual(
    sent.map((request) => [
      request.method,
      request.url,
      request.headers.get('content-type')?.split(';')[0],
    ]),
    [
      ['POST', 'https://api.test/notes', 'application/json'],
      ['POST', 'https://api.test/notes', 'application/x-www-form-urlencoded'],
      ['POST', 'https://api.test/notes', 'multipart/form-data'],
      ['POST', 'https://api.test/notes', 'text/plain'],
      ['POST', 'https://api.test/notes', 'application/octet-stream'],
    ],
  );
  assert.equal(await sent[0]?.text(), '{"title":"json"}');
  assert.equal(await sent[1]?.text(), 'title=form');
  const form = await sent[2]?.formData();
  assert.equal(form?.get('title'), 'upload');
  const file = form.get('file');
  assert.ok(file instanceof Blob);
  assert.equal(await file.text(), 'bytes');
  assert.equal(await sent[3]?.text(), 'plain');
  assert.equal(await sent[4]?.text(), 'raw');
});

test('rpc agents get a tool for every input a JSON tool call can send, each advertising and sending its own input', async () => {
  await using directory = await new TemporaryFiles().directory(
    'rpc-request-tools-',
  );
  const { sent, fetch } = capture();
  const agents = await toAgents(
    await specFile(directory.path, notesSpec(everyEncoding)),
    { baseUrl: 'https://api.test', fetch },
  );
  assert.ok(agents.notes);
  const tools: Record<string, Tool> = agents.notes.tools;
  const call = { toolCallId: 'call-1', messages: [], context: {} };

  await tools.createNote?.execute?.({ title: 'json' }, call);
  await tools.createNoteUrlencoded?.execute?.({ title: 'form' }, call);
  await tools.createNoteText?.execute?.({ $body: 'plain' }, call);

  assert.deepEqual(Object.keys(tools), [
    'createNote',
    'createNoteUrlencoded',
    'createNoteText',
  ]);
  const advertised = await Promise.all(
    Object.values(tools).map(
      async (tool) => (await asSchema(tool.inputSchema).jsonSchema).properties,
    ),
  );
  assert.deepEqual(
    advertised.map((properties) => Object.keys(properties ?? {})),
    [['title'], ['title'], ['$body']],
  );
  assert.deepEqual(
    await Promise.all(
      sent.map(async (request) => [
        request.headers.get('content-type'),
        await request.text(),
      ]),
    ),
    [
      ['application/json', '{"title":"json"}'],
      ['application/x-www-form-urlencoded', 'title=form'],
      ['text/plain', 'plain'],
    ],
  );
});

const attachments: SchemaObject = {
  type: 'object',
  properties: {
    files: { type: 'array', items: binary },
    tags: { type: 'array', items: { type: 'string' } },
    note: { type: 'string' },
  },
  required: ['files'],
};

test('rpc sends a multipart array of files as one part per file', async () => {
  await using directory = await new TemporaryFiles().directory('rpc-files-');
  const { sent, fetch } = capture();
  const client = await rpc(
    await specFile(
      directory.path,
      notesSpec({ 'multipart/form-data': { schema: attachments } }),
    ),
    { fetch },
  );

  await client.request('POST /notes', {
    files: [new Blob(['a']), new Blob(['b'])],
  });

  const [request] = sent;
  assert.ok(request);
  const files = (await request.formData()).getAll('files');
  assert.deepEqual(
    await Promise.all(
      files.map(async (file) =>
        typeof file === 'string' ? file : file.text(),
      ),
    ),
    ['a', 'b'],
  );
});

test('rpc sends a multipart array of strings as one part per string', async () => {
  await using directory = await new TemporaryFiles().directory('rpc-tags-');
  const { sent, fetch } = capture();
  const client = await rpc(
    await specFile(
      directory.path,
      notesSpec({ 'multipart/form-data': { schema: attachments } }),
    ),
    { fetch },
  );

  await client.request('POST /notes', { files: [], tags: ['x', 'y'] });

  assert.deepEqual((await sent[0]?.formData())?.getAll('tags'), ['x', 'y']);
});

test('rpc sends no multipart part for a field the caller leaves out or an empty array', async () => {
  await using directory = await new TemporaryFiles().directory('rpc-absent-');
  const { sent, fetch } = capture();
  const client = await rpc(
    await specFile(
      directory.path,
      notesSpec({ 'multipart/form-data': { schema: attachments } }),
    ),
    { fetch },
  );

  await client.request('POST /notes', { files: [new Blob(['a'])] });
  await client.request('POST /notes', { files: [new Blob(['a'])], tags: [] });

  const [first, second] = sent;
  assert.ok(first);
  assert.ok(second);
  assert.deepEqual([...(await first.formData()).keys()], ['files']);
  assert.deepEqual([...(await second.formData()).keys()], ['files']);
});

const form: SchemaObject = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    note: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
  },
  required: ['title'],
};

test('rpc sends no urlencoded entry for a field the caller leaves out, and one entry per array item', async () => {
  await using directory = await new TemporaryFiles().directory('rpc-form-');
  const { sent, fetch } = capture();
  const client = await rpc(
    await specFile(
      directory.path,
      notesSpec({ 'application/x-www-form-urlencoded': { schema: form } }),
    ),
    { fetch },
  );

  await client.request('POST /notes', { title: 't' });
  await client.request('POST /notes', { title: 't', tags: ['x', 'y'] });

  assert.equal(await sent[0]?.text(), 'title=t');
  assert.deepEqual(new URLSearchParams(await sent[1]?.text()).getAll('tags'), [
    'x',
    'y',
  ]);
});

test('rpc sends a query array as one entry per item under its key', async () => {
  await using directory = await new TemporaryFiles().directory('rpc-query-');
  const { sent, fetch } = capture();
  const client = await rpc(
    await specFile(directory.path, {
      openapi: '3.1.0',
      info: { title: 'Notes', version: '1.0.0' },
      servers: [{ url: 'https://api.test' }],
      paths: {
        '/notes': {
          get: {
            operationId: 'listNotes',
            tags: ['notes'],
            parameters: [
              {
                name: 'tags',
                in: 'query',
                schema: { type: 'array', items: { type: 'string' } },
              },
            ],
            responses: { '204': { description: 'Listed' } },
          },
        },
      },
    }),
    { fetch },
  );

  await client.request('GET /notes', { tags: ['x', 'y'] });

  const [request] = sent;
  assert.ok(request);
  assert.equal(new URL(request.url).search, '?tags=x&tags=y');
});

test('rpc agents keep every group: a spaced, a digit-leading and an untagged one', async () => {
  await using directory = await new TemporaryFiles().directory('rpc-groups-');
  const listed = { '204': { description: 'Done' } };
  const agents = await toAgents(
    await specFile(directory.path, {
      openapi: '3.1.0',
      info: { title: 'Accounts', version: '1.0.0' },
      servers: [{ url: 'https://api.test' }],
      tags: [
        { name: 'User Profiles', description: 'Profiles of users' },
        { name: '2fa', description: 'Two factor' },
        { name: 'billing', description: 'Invoices' },
      ],
      paths: {
        '/profiles': {
          get: {
            operationId: 'listProfiles',
            tags: ['User Profiles'],
            responses: listed,
          },
        },
        '/2fa': {
          post: {
            operationId: 'enableTwoFactor',
            tags: ['2fa'],
            responses: listed,
          },
        },
        '/invoices': {
          get: {
            operationId: 'listInvoices',
            tags: ['billing'],
            responses: listed,
          },
        },
        '/health': { get: { operationId: 'checkHealth', responses: listed } },
      },
    }),
    { baseUrl: 'https://api.test', fetch: capture().fetch },
  );

  assert.ok(agents.user_profiles);
  assert.ok(agents._2fa);
  assert.ok(agents.billing);
  assert.deepEqual(Object.keys(agents.user_profiles.tools), ['listProfiles']);
  assert.deepEqual(Object.keys(agents._2fa.tools), ['enableTwoFactor']);
  assert.deepEqual(Object.keys(agents.billing.tools), ['listInvoices']);
  assert.ok(
    Object.values(agents)
      .flatMap((agent) => Object.keys(agent.tools))
      .includes('checkHealth'),
  );
});

test("an rpc agent takes the tag's authored x-name and x-instructions first, else its summary or name and description, and has no instructions without either", async () => {
  await using directory = await new TemporaryFiles().directory(
    'rpc-agent-rule-',
  );
  const agents = await toAgents(
    await specFile(directory.path, {
      openapi: '3.2.0',
      info: { title: 'Agents', version: '1.0.0' },
      servers: [{ url: 'https://api.test' }],
      tags: [
        {
          name: 'billing',
          summary: 'Billing',
          description: 'Invoices',
          'x-name': "Billing 'Agent'",
          'x-instructions': 'Handle invoices',
        },
        {
          name: 'notes',
          summary: 'Notes',
          description: 'Use `notes` and ${x}\nthen stop',
        },
        { name: 'plain' },
      ],
      paths: {
        '/invoices': {
          get: {
            operationId: 'listInvoices',
            tags: ['billing'],
            responses: { '204': { description: 'Done' } },
          },
        },
        '/notes': {
          get: {
            operationId: 'listNotes',
            tags: ['notes'],
            responses: { '204': { description: 'Done' } },
          },
        },
        '/plain': {
          get: {
            operationId: 'getPlain',
            tags: ['plain'],
            responses: { '204': { description: 'Done' } },
          },
        },
      },
    }),
    { baseUrl: 'https://api.test', fetch: capture().fetch },
  );

  assert.equal(agents.billing?.id, "Billing 'Agent'");
  assert.equal(agents.billing.instructions, 'Handle invoices');
  assert.equal(agents.notes?.id, 'Notes');
  assert.equal(agents.notes.instructions, 'Use `notes` and ${x}\nthen stop');
  assert.ok(agents.plain);
  assert.deepEqual(Object.keys(agents.plain).sort(), ['id', 'tools']);
  assert.equal(agents.plain.id, 'plain');
});
