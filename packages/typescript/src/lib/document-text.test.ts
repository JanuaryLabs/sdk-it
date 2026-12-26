import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type {
  ContentObject,
  OpenAPIObject,
  PathsObject,
  ReferenceObject,
  SchemaObject,
} from 'openapi3-ts/oas31';

import {
  analysisWorkspace,
  loadGeneratedModule,
  typecheck,
  workspaceDirectory,
} from '@sdk-it/testing';
import { generate, renderModule } from '@sdk-it/typescript';

/** Text that is valid everywhere a document holds text, and that ends each kind of literal and comment when it is written as it is. */
const hostile =
  '`${(globalThis.documentCode = 1)}` \' + (globalThis.documentCode = 1) + \' " + (globalThis.documentCode = 1) + " */ globalThis.documentCode = 1; /* \\t\nglobalThis.documentCode = 1; //\u2028globalThis.documentCode = 1;';

const responses = { '204': { description: 'Done' } };

function documentCode(): unknown {
  return Reflect.get(globalThis, 'documentCode');
}

/** An API of one POST operation on `path`, with `body` as its JSON body and as its response. */
function echoSpec(
  path: string,
  body: SchemaObject | ReferenceObject,
): OpenAPIObject {
  const content = { 'application/json': { schema: body } };
  return {
    openapi: '3.1.0',
    info: { title: 'Echo', version: '1.0.0' },
    servers: [{ url: 'https://api.test' }],
    tags: [{ name: 'echo' }],
    paths: {
      [path]: {
        post: {
          operationId: 'echo',
          tags: ['echo'],
          requestBody: { required: true, content },
          responses: { '200': { description: 'The body', content } },
        },
      },
    },
  };
}

void test.each(
  [
    {
      place: 'a property name',
      path: '/echo',
      schema: {
        type: 'object',
        properties: { [hostile]: { type: 'string' } },
        required: [hostile],
      },
      input: { [hostile]: 'kept' },
    },
    {
      place: 'an enum value',
      path: '/echo',
      schema: {
        type: 'object',
        properties: { kind: { type: 'string', enum: [hostile, 'plain'] } },
        required: ['kind'],
      },
      input: { kind: hostile },
    },
    {
      place: 'a path',
      path: `/echo/${hostile}`,
      schema: { type: 'object', properties: { title: { type: 'string' } } },
      input: { title: 'kept' },
    },
    {
      place: 'a property description and its default and example',
      path: '/echo',
      schema: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: hostile,
            default: hostile,
            examples: [hostile],
          },
        },
      },
      input: { title: 'kept' },
    },
  ] as const satisfies {
    place: string;
    path: string;
    schema: SchemaObject;
    input: Record<string, string>;
  }[],
  ({ place, path, schema, input }) =>
    test(`a generated SDK keeps the text of ${place} that holds quotes, a backtick, \${...}, a backslash, */ and line breaks, and runs none of it`, async () => {
      await using workspace = await workspaceDirectory('document-text-');
      await generate(echoSpec(path, structuredClone(schema)), {
        output: workspace.path,
        name: 'Echo',
        packageName: '@acme/echo',
        readme: false,
        mode: 'full',
      });

      const { files, diagnostics } = typecheck(
        join(workspace.path, 'tsconfig.json'),
      );
      const sdk = await loadGeneratedModule(
        join(workspace.path, 'src/index.ts'),
      );
      const client = sdk.createClient('createEcho', {
        baseUrl: 'https://api.test',
        fetch: async (request: Request) => Response.json(await request.json()),
      });
      const output = await client.request(`POST ${path}`, input);

      assert.ok(files.some((file) => file.endsWith('src/client.ts')));
      assert.deepEqual(diagnostics, []);
      assert.deepEqual(output, input);
      assert.equal(documentCode(), undefined);
    }),
);

void test('a one-module SDK keeps a description and a pattern that hold NUL characters inside their comment and their regular expression, and runs none of the text', async () => {
  const mark = '*\0@[]\0/ globalThis.documentCode = 1; /*\0';
  const { text } = await renderModule(
    echoSpec('/echo', {
      type: 'object',
      properties: {
        title: { type: 'string', description: mark },
        code: { type: 'string', pattern: '^a\0Date\0b$' },
      },
    }),
    { name: 'Echo' },
  );
  await using workspace = await analysisWorkspace('document-text-module-', {
    'echo.ts': text,
  });

  const { diagnostics } = typecheck(workspace.tsconfig);
  const sdk = await loadGeneratedModule(join(workspace.path, 'echo.ts'));

  assert.deepEqual(diagnostics, []);
  assert.equal(documentCode(), undefined);
  const input = sdk.schema('echoSchema');
  assert.equal(input.safeParse({ code: 'a\0Date\0b' }).success, true);
  assert.equal(input.safeParse({ code: 'aDateb' }).success, false);
});

void test('a pattern with a lone surrogate validates the same text once the SDK is written to disk, also beside an escaped surrogate', async () => {
  const { text } = await renderModule(
    echoSpec('/echo', {
      type: 'object',
      properties: {
        alone: { type: 'string', pattern: '^\ud800$' },
        beside: { type: 'string', pattern: '^\ud800\\udc00$' },
      },
    }),
    { name: 'Echo' },
  );
  await using workspace = await analysisWorkspace('document-text-pattern-', {
    'echo.ts': text,
  });

  const sdk = await loadGeneratedModule(join(workspace.path, 'echo.ts'));
  const input = sdk.schema('echoSchema');

  assert.equal(input.safeParse({ alone: '\ud800' }).success, true);
  assert.equal(input.safeParse({ alone: '\ufffd' }).success, false);
  // JSON Schema matches code points, so the two halves never match a pair.
  assert.equal(input.safeParse({ beside: '\u{10000}' }).success, false);
});

void test('a generated SDK sends a recursive property whose name holds quotes, a backtick, ${...} and line breaks, and runs none of it', async () => {
  await using workspace = await workspaceDirectory('document-text-recursive-');
  const spec = echoSpec('/echo', { $ref: '#/components/schemas/Tree' });
  spec.components = {
    schemas: {
      Tree: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          [hostile]: { $ref: '#/components/schemas/Tree' },
        },
      },
    },
  };
  await generate(spec, {
    output: workspace.path,
    name: 'Echo',
    packageName: '@acme/echo',
    readme: false,
    mode: 'full',
  });

  const { diagnostics } = typecheck(join(workspace.path, 'tsconfig.json'));
  const sdk = await loadGeneratedModule(join(workspace.path, 'src/index.ts'));
  const client = sdk.createClient('createEcho', {
    baseUrl: 'https://api.test',
    fetch: async (request: Request) => Response.json(await request.json()),
  });
  const input = { [hostile]: { [hostile]: { label: 'kept' } } };
  const output = await client.request('POST /echo', input);

  assert.deepEqual(diagnostics, []);
  assert.deepEqual(output, input);
  assert.equal(documentCode(), undefined);
});

void test('a component key that starts with a digit and holds code gives a generated SDK that type-checks and runs none of it', async () => {
  const key = "2fa'); globalThis.documentCode = 1; ('";
  const spec = echoSpec('/echo', {
    type: 'object',
    properties: { setup: { $ref: `#/components/schemas/${key}` } },
  });
  spec.components = {
    schemas: {
      [key]: { type: 'object', properties: { code: { type: 'string' } } },
    },
  };
  const { text } = await renderModule(spec, { name: 'Echo' });
  await using workspace = await analysisWorkspace('document-text-digit-', {
    'echo.ts': text,
  });

  const { diagnostics } = typecheck(workspace.tsconfig);
  await loadGeneratedModule(join(workspace.path, 'echo.ts'));

  assert.deepEqual(diagnostics, []);
  assert.equal(documentCode(), undefined);
});

void test('a component key that holds a slash or a quote, or is a device name of Windows, and a tag and an operationId that are one, give file names that every file system can hold', async () => {
  await using workspace = await workspaceDirectory('document-text-files-');
  const keys = ["it's", 'con', 'PRN', 'aux', 'nul', 'com1', 'lpt9', 'lpt²'];
  const spec = echoSpec('/echo', {
    type: 'object',
    properties: Object.fromEntries(
      keys.map((key) => [key, { $ref: `#/components/schemas/${key}` }]),
    ),
  });
  spec.components = {
    schemas: Object.fromEntries(
      [...keys, 'a/b'].map((key) => [
        key,
        {
          type: 'object',
          properties: { code: { const: key } },
          required: ['code'],
        },
      ]),
    ),
  };
  const content: ContentObject = {
    'application/json': { schema: { type: 'string' } },
  };
  spec.paths = {
    ...spec.paths,
    '/com2': {
      get: {
        operationId: 'com2',
        tags: ['con'],
        responses: { '200': { description: 'Done', content } },
      },
    },
  };
  await generate(spec, {
    output: workspace.path,
    name: 'Echo',
    packageName: '@acme/echo',
    readme: false,
    mode: 'full',
  });

  const { diagnostics } = typecheck(join(workspace.path, 'tsconfig.json'));
  const files = await readdir(join(workspace.path, 'src'), { recursive: true });
  const schemas = await readdir(join(workspace.path, 'src/inputs/schemas'));
  const models = await readdir(join(workspace.path, 'src/models'));
  const sdk = await loadGeneratedModule(join(workspace.path, 'src/index.ts'));
  const input = Object.fromEntries(keys.map((key) => [key, { code: key }]));

  assert.deepEqual(diagnostics, []);
  assert.deepEqual(
    [...schemas, ...models].filter((file) => !/^[a-z\d²-]+\.ts$/.test(file)),
    [],
  );
  assert.deepEqual(
    files.filter((file) =>
      /^(?:con|prn|aux|nul|com\d|lpt[\d²])$/i.test(basename(file, '.ts')),
    ),
    [],
  );
  assert.deepEqual(sdk.schema('echoSchema').parse(input), input);
});

void test('two tags that differ only in punctuation keep their operations apart in the generated SDK', async () => {
  await using workspace = await workspaceDirectory('document-text-tags-');
  const spec = echoSpec('/echo', { type: 'object' });
  spec.paths = {
    '/codes': {
      get: { operationId: 'listCodes', tags: ["2'fa"], responses },
    },
    '/devices': {
      get: { operationId: 'listDevices', tags: ['2-fa'], responses },
    },
  };
  await generate(spec, {
    output: workspace.path,
    name: 'Echo',
    packageName: '@acme/echo',
    readme: false,
    mode: 'full',
  });

  const { diagnostics } = typecheck(join(workspace.path, 'tsconfig.json'));
  const sdk = await loadGeneratedModule(join(workspace.path, 'src/index.ts'));
  const sent: string[] = [];
  const client = sdk.createClient('createEcho', {
    baseUrl: 'https://api.test',
    fetch: (request: Request) => {
      sent.push(request.url);
      return Promise.resolve(new Response(null, { status: 204 }));
    },
  });
  await client.request('GET /codes', {});
  await client.request('GET /devices', {});

  assert.deepEqual(diagnostics, []);
  assert.deepEqual(sent, [
    'https://api.test/codes',
    'https://api.test/devices',
  ]);
});

void test.each(
  [{ agentTools: 'ai-sdk' }, { agentTools: 'openai-agents' }] as const,
  ({ agentTools }) =>
    test(`an SDK with ${agentTools} tools whose tags are names that the generated files use type-checks, loads and reaches every operation`, async () => {
      await using workspace = await workspaceDirectory('document-text-tags-');
      const tags = [
        'z',
        'http',
        'outputs',
        'toRequest',
        'json',
        'urlencoded',
        'formdata',
        'text',
        'binary',
        'empty',
        'chunked',
        'buffered',
        'bodyless',
        'sse',
        'createHeadersInterceptor',
        'fetchType',
        'tool',
        'schemas',
        'coerceContext',
        'input',
        'baseUrl',
        'options',
        'eval',
        'pets',
      ];
      const spec = echoSpec('/echo', { type: 'object' });
      const content: ContentObject = {
        'application/json': { schema: { type: 'string' } },
      };
      spec.paths = Object.fromEntries(
        tags.map((tag) => [
          `/${tag}`,
          {
            get: {
              operationId: `read ${tag}`,
              tags: [tag],
              responses: { '200': { description: 'The tag', content } },
            },
          },
        ]),
      );
      await generate(spec, {
        output: workspace.path,
        name: 'Echo',
        packageName: '@acme/echo',
        readme: false,
        mode: 'full',
        agentTools,
      });

      const { diagnostics } = typecheck(join(workspace.path, 'tsconfig.json'));
      const agents = await loadGeneratedModule(
        join(workspace.path, 'src/agents.ts'),
      );
      const sdk = await loadGeneratedModule(
        join(workspace.path, 'src/index.ts'),
      );
      const client = sdk.createClient('createEcho', {
        baseUrl: 'https://api.test',
        fetch: (request: Request) =>
          Promise.resolve(
            Response.json(new URL(request.url).pathname.slice(1)),
          ),
      });
      const answers = await Promise.all(
        tags.map((tag) => client.request(`GET /${tag}`, {})),
      );

      assert.deepEqual(diagnostics, []);
      assert.deepEqual(answers, tags);
      assert.deepEqual(
        new Set(agents.keys()),
        new Set(tags.map((tag) => (tag === 'pets' ? tag : `${tag}_`))),
      );
    }),
);

void test('a component key that starts with a digit gives a generated SDK that type-checks', async () => {
  const spec = echoSpec('/echo', {
    type: 'object',
    properties: { setup: { $ref: '#/components/schemas/2fa.setup' } },
  });
  spec.components = {
    schemas: {
      '2fa.setup': { type: 'object', properties: { code: { type: 'string' } } },
    },
  };
  const { text } = await renderModule(spec, { name: 'Echo' });
  await using workspace = await analysisWorkspace('document-text-digit-', {
    'echo.ts': text,
  });

  const { diagnostics } = typecheck(workspace.tsconfig);

  assert.deepEqual(diagnostics, []);
});

void test('a generated SDK whose tag starts with a digit and holds punctuation, whose component key holds a quote and whose response key is constructor type-checks and loads', async () => {
  await using workspace = await workspaceDirectory('document-text-names-');
  const $ref = "#/components/schemas/it's";
  const spec = echoSpec('/echo', {
    type: 'object',
    properties: { own: { $ref } },
  });
  const content = { 'application/json': { schema: { $ref } } };
  spec.tags = [{ name: '2fa; "beta"' }];
  spec.paths = {
    '/echo': {
      post: {
        operationId: 'echo',
        tags: ['2fa; "beta"'],
        requestBody: { required: true, content },
        responses: {
          '200': { description: 'The body', content },
          constructor: { description: 'No status', content },
        },
      },
    },
  };
  spec.components = {
    schemas: {
      "it's": { type: 'object', properties: { code: { type: 'string' } } },
    },
  };
  await generate(spec, {
    output: workspace.path,
    name: 'Echo',
    packageName: '@acme/echo',
    readme: false,
    mode: 'full',
    agentTools: 'ai-sdk',
  });

  const { diagnostics } = typecheck(join(workspace.path, 'tsconfig.json'));
  const agents = await loadGeneratedModule(
    join(workspace.path, 'src/agents.ts'),
  );
  const sdk = await loadGeneratedModule(join(workspace.path, 'src/index.ts'));
  const input = sdk.schema('echoSchema');

  assert.deepEqual(diagnostics, []);
  assert.deepEqual(agents.keys('_2fa_beta', 'tools'), ['echo']);
  assert.equal(input.safeParse({ code: 'x' }).success, true);
});

void test('generate refuses a tag and a component key that hold no character of a TypeScript identifier, and names each', async () => {
  await using workspace = await workspaceDirectory('document-text-names-');
  const options = {
    output: workspace.path,
    name: 'Echo',
    packageName: '@acme/echo',
  };
  const tagged = echoSpec('/echo', { type: 'object' });
  tagged.paths = {
    '/echo': {
      get: {
        operationId: 'echo',
        tags: ['数据'],
        responses: { '204': { description: 'Done' } },
      },
    },
  };
  const named = echoSpec('/echo', {
    type: 'object',
    properties: { data: { $ref: '#/components/schemas/数据' } },
  });
  named.components = {
    schemas: {
      数据: { type: 'object', properties: { a: { type: 'string' } } },
    },
  };

  await assert.rejects(generate(tagged, options), {
    name: 'TypeError',
    message:
      'The operation tag "数据" (GET /echo) has no letter, digit or underscore (A-Z, a-z, 0-9, _) to name its group with; rename the tag in the spec',
  });
  await assert.rejects(generate(named, options), {
    name: 'TypeError',
    message:
      'The schema "数据" of components.schemas has no letter, digit or underscore (A-Z, a-z, 0-9, _) to name its TypeScript type with; rename it in the spec',
  });
});

void test.each(
  [
    {
      origin: 'the document gives',
      authored: { tags: ['2fa'] },
      message:
        'The operation tags "2\'fa" (GET /codes) and "2fa" (POST /2fa) both become the identifier _2fa; rename one of them in the spec',
    },
    {
      origin: 'the document and a path give',
      authored: {},
      message:
        'The operation tags "2\'fa" (GET /codes) and "_2fa" (made from the path of POST /2fa) both become the identifier _2fa; rename one of them in the spec',
    },
  ],
  ({ origin, authored, message }) =>
    test(`generate refuses two tags that ${origin} when both become one identifier, and names each with its operation`, async () => {
      await using workspace = await workspaceDirectory('document-text-tags-');
      const spec = echoSpec('/echo', { type: 'object' });
      spec.paths = {
        '/codes': {
          get: { operationId: 'listCodes', tags: ["2'fa"], responses },
        },
        '/2fa': { post: { operationId: 'enable', ...authored, responses } },
      };

      await assert.rejects(
        generate(spec, {
          output: workspace.path,
          name: 'Echo',
          packageName: '@acme/echo',
        }),
        { name: 'TypeError', message },
      );
    }),
);

const lost: SchemaObject = {
  type: 'object',
  properties: Object.fromEntries([['__proto__', { type: 'string' }]]),
};
const lostContent: ContentObject = { 'application/json': { schema: lost } };

void test.each(
  [
    {
      holder: 'a component schema',
      paths: {},
      components: {
        schemas: { Pet: { type: 'object', properties: { owner: lost } } },
      },
      subject:
        'The property "__proto__" of components.schemas.Pet/properties/owner',
    },
    {
      holder: 'a component response',
      paths: {},
      components: {
        responses: { Gone: { description: 'Gone', content: lostContent } },
      },
      subject:
        'The property "__proto__" of components.responses.Gone (application/json)',
    },
    {
      holder: 'a component request body',
      paths: {},
      components: { requestBodies: { Pet: { content: lostContent } } },
      subject:
        'The property "__proto__" of components.requestBodies.Pet (application/json)',
    },
    {
      holder: 'a component parameter',
      paths: {},
      components: {
        parameters: { Lost: { name: '__proto__', in: 'header' } },
      },
      subject: 'The header parameter "__proto__" of components.parameters.Lost',
    },
    {
      holder: 'an operation parameter',
      paths: {
        '/pets': {
          get: { parameters: [{ name: '__proto__', in: 'query' }], responses },
        },
      },
      components: {},
      subject: 'The query parameter "__proto__" of GET /pets',
    },
    {
      holder: 'the schema of an operation parameter',
      paths: {
        '/pets': {
          get: {
            parameters: [{ name: 'filter', in: 'query', schema: lost }],
            responses,
          },
        },
      },
      components: {},
      subject:
        'The property "__proto__" of the query parameter "filter" of GET /pets',
    },
    {
      holder: 'the content of an operation parameter',
      paths: {
        '/pets': {
          get: {
            parameters: [{ name: 'filter', in: 'query', content: lostContent }],
            responses,
          },
        },
      },
      components: {},
      subject:
        'The property "__proto__" of the query parameter "filter" of GET /pets (application/json)',
    },
    {
      holder: 'a request body',
      paths: {
        '/pets': { post: { requestBody: { content: lostContent }, responses } },
      },
      components: {},
      subject:
        'The property "__proto__" of the request body of POST /pets (application/json)',
    },
    {
      holder: 'a response',
      paths: {
        '/pets': {
          get: {
            responses: { '200': { description: 'Pet', content: lostContent } },
          },
        },
      },
      components: {},
      subject:
        'The property "__proto__" of the 200 response of GET /pets (application/json)',
    },
  ] as const satisfies {
    holder: string;
    paths: PathsObject;
    components: OpenAPIObject['components'];
    subject: string;
  }[],
  ({ holder, paths, components, subject }) =>
    test(`generate refuses the name __proto__ in ${holder}, and names the place`, async () => {
      await using workspace = await workspaceDirectory('document-text-proto-');

      await assert.rejects(
        generate(
          {
            openapi: '3.1.0',
            info: { title: 'Pets', version: '1.0.0' },
            paths: structuredClone(paths),
            components: structuredClone(components),
          },
          {
            output: workspace.path,
            name: 'Pets',
            packageName: '@acme/pets',
          },
        ),
        {
          name: 'TypeError',
          message: `${subject} cannot be generated: JavaScript reads that name as the prototype of an object, so the generated client would drop the value; rename it in the spec`,
        },
      );
    }),
);
