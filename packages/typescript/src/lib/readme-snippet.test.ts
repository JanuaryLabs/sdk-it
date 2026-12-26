import { TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { OpenAPIObject } from 'openapi3-ts/oas31';

import { valueAtPointer } from '@sdk-it/core/json-pointer.js';
import { typecheck, workspaceDirectory } from '@sdk-it/testing';
import { generate } from '@sdk-it/typescript';

const pets: OpenAPIObject = {
  openapi: '3.1.0',
  info: { title: 'Demo', version: '1.0.0' },
  servers: [{ url: 'https://api.example.com' }],
  paths: {
    '/pets': {
      post: {
        operationId: 'createPet',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name'],
                properties: {
                  name: { type: 'string' },
                  age: { type: 'integer' },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Created',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['id'],
                  properties: { id: { type: 'string' } },
                },
              },
            },
          },
        },
      },
    },
    '/pets/{petId}': {
      get: {
        operationId: 'getPet',
        parameters: [
          {
            name: 'petId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': {
            description: 'The pet name',
            content: { 'text/plain': { schema: { type: 'string' } } },
          },
        },
      },
    },
  },
};

async function readmeOf(spec: OpenAPIObject) {
  await using output = await new TemporaryFiles().directory('readme-snippet-');
  await generate(spec, {
    output: output.path,
    name: 'Demo',
    packageName: '@acme/pets',
    readme: true,
  });
  return await readFile(join(output.path, 'README.md'), 'utf8');
}

function typescriptBlocks(readme: string) {
  return [...readme.matchAll(/```typescript\n([\s\S]*?)```/g)].flatMap(
    ([, code]) => (code === undefined ? [] : [code]),
  );
}

test('a README request snippet is one statement that ends with one semicolon', async () => {
  const readme = await readmeOf({
    openapi: '3.1.0',
    info: { title: 'Demo', version: '1.0.0' },
    servers: [{ url: 'https://api.example.com' }],
    paths: {
      '/pets': {
        get: {
          operationId: 'listPets',
          responses: {
            '200': {
              description: 'The pets',
              content: { 'application/json': { schema: { type: 'string' } } },
            },
          },
        },
      },
    },
  });

  assert.match(
    readme,
    /^const result = await demo\.request\('GET \/pets', \{\}\);$/m,
  );
  assert.doesNotMatch(readme, /;;/);
});

const catalog: OpenAPIObject = {
  ...pets,
  components: {
    securitySchemes: {
      bearer: { type: 'http', scheme: 'bearer' },
      apiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
    },
  },
  security: [{ bearer: [] }, { apiKey: [] }],
  paths: {
    ...pets.paths,
    '/owners/{ownerId}/pets': {
      get: {
        operationId: 'listOwnerPets',
        parameters: [
          {
            name: 'ownerId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
          { name: 'limit', in: 'query', schema: { type: 'integer' } },
          { name: 'offset', in: 'query', schema: { type: 'integer' } },
          {
            name: 'X-Trace',
            in: 'header',
            description: 'A trace id',
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': {
            description: 'A page of pets',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    data: { type: 'array', items: { type: 'string' } },
                    hasMore: { type: 'boolean' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/pets/{petId}/photo': {
      get: {
        operationId: 'downloadPhoto',
        parameters: [
          {
            name: 'petId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': {
            description: 'The photo',
            content: {
              'application/octet-stream': {
                schema: { type: 'string', format: 'binary' },
              },
            },
          },
        },
      },
    },
  },
};

function section(readme: string, heading: string) {
  const start = readme.indexOf(heading);
  assert.notEqual(start, -1, `${heading} is in the README`);
  const end = readme.indexOf('\n### ', start + heading.length);
  return readme.slice(start, end === -1 ? undefined : end);
}

test('every README code block that uses the client type-checks against the generated SDK', async () => {
  await using workspace = await workspaceDirectory('readme-typecheck-');
  await generate(catalog, {
    output: workspace.path,
    name: 'Demo',
    packageName: '@acme/pets',
    readme: true,
    mode: 'full',
  });
  const readme = await readFile(join(workspace.path, 'README.md'), 'utf8');
  const blocks = typescriptBlocks(readme).filter((code) =>
    /\b(?:demo|createDemo)\b/.test(code),
  );

  for (const [index, code] of blocks.entries()) {
    await writeFile(
      join(workspace.path, 'src', `readme-${index}.ts`),
      `${code.replaceAll(/(['"])@acme\/pets\1/g, "'./index.ts'")}\nexport {};\n`,
    );
  }
  const { files, diagnostics } = typecheck(
    join(workspace.path, 'tsconfig.json'),
  );

  assert.deepEqual(diagnostics, []);
  assert.equal(
    files.filter((file) => /src\/readme-\d+\.ts$/.test(file)).length,
    blocks.length,
  );
  assert.ok(blocks.some((code) => code.includes('iterPages')));
  assert.ok(blocks.some((code) => code.includes("'GET /pets/{petId}/photo'")));
  assert.ok(blocks.some((code) => code.includes('"apiKey":')));
});

test('the package.json and the README name the package that generate is given', async () => {
  await using output = await new TemporaryFiles().directory('readme-package-');
  const { packageName } = await generate(pets, {
    output: output.path,
    name: 'Demo',
    packageName: '@acme/pets',
    readme: true,
    mode: 'full',
  });
  const manifest: unknown = JSON.parse(
    await readFile(join(output.path, 'package.json'), 'utf8'),
  );
  const readme = await readFile(join(output.path, 'README.md'), 'utf8');

  assert.equal(packageName, '@acme/pets');
  assert.equal(valueAtPointer(manifest, ['name']), '@acme/pets');
  assert.match(readme, /^npm install @acme\/pets$/m);
  assert.match(readme, /from '@acme\/pets';/);
  assert.doesNotMatch(readme, /@demo\/sdk/);
});

test("the README pagination section calls the spec's paginated operation", async () => {
  const readme = await readmeOf(catalog);

  const pagination = readme.slice(
    readme.indexOf('## Pagination'),
    readme.indexOf('## Error Handling'),
  );
  const endpoints = new Set(
    [...pagination.matchAll(/demo\.request\('([^']+)'/g)].map(
      ([, endpoint]) => endpoint,
    ),
  );
  assert.deepEqual([...endpoints], ['GET /owners/{ownerId}/pets']);
  assert.match(pagination, /"ownerId": "example"/);
  assert.match(pagination, /`offset` and `limit`/);
  assert.doesNotMatch(readme, /\/products|pageSize/);
});

test('the README of a spec without a paginated operation has no pagination section', async () => {
  const readme = await readmeOf(pets);

  assert.doesNotMatch(readme, /^## Pagination$/m);
  assert.doesNotMatch(readme, /iterPages/);
});

test("a bodyless operation's input documents its parameters and no unknown type", async () => {
  const readme = await readmeOf(catalog);

  const [, input = ''] = section(
    readme,
    '### listOwnerPets | _GET /owners/{ownerId}/pets_',
  ).split('#### Input');
  assert.notEqual(input, '', 'the operation has an Input section');
  const documented = input.slice(0, input.indexOf('#### Output'));
  assert.match(
    documented,
    /^\| `ownerId` \| path \| `string` \| Yes \| {2}\|$/m,
  );
  assert.match(
    documented,
    /^\| `limit` \| query \| `integer` \| No \| {2}\|$/m,
  );
  assert.match(
    documented,
    /^\| `X-Trace` \| header \| `string` \| No \| A trace id \|$/m,
  );
  assert.doesNotMatch(documented, /unknown|ListOwnerPetsInput/);
  assert.doesNotMatch(readme, /listownerpetsinput/);
});

test('the README stream download reads the stream with the Web Streams API', async () => {
  const readme = await readmeOf(catalog);

  const [download = ''] = typescriptBlocks(
    section(readme, '### downloadPhoto | _GET /pets/{petId}/photo_'),
  );
  assert.notEqual(download, '');
  assert.match(download, /^for await \(const chunk of stream\) \{$/m);
  assert.doesNotMatch(download, /writeFile|node:/);
});

test('a README authentication block imports the client it creates', async () => {
  const readme = await readmeOf(catalog);

  const authentication = readme.slice(
    readme.indexOf('## Authentication'),
    readme.indexOf('## Pagination'),
  );
  assert.deepEqual(
    typescriptBlocks(authentication).map(
      (code) => /^import \{ createDemo \} .*$/m.exec(code)?.[0],
    ),
    [
      "import { createDemo } from '@acme/pets';",
      "import { createDemo } from '@acme/pets';",
    ],
  );
});

test('the README error examples call the first operation of the spec', async () => {
  const readme = await readmeOf(pets);

  const errorHandling = readme.slice(
    readme.indexOf('## Error Handling'),
    readme.indexOf('## API Reference'),
  );
  const requests = [...errorHandling.matchAll(/demo\.request\('([^']+)'/g)];
  assert.deepEqual(
    requests.map(([, endpoint]) => endpoint),
    ['POST /pets', 'POST /pets', 'POST /pets'],
  );
  assert.match(errorHandling, /"name": 123/);
  assert.doesNotMatch(readme, /\/users|\/api\/data/);
});

test('the README ParseError example sends an input the client refuses', async (t) => {
  await using workspace = await workspaceDirectory('readme-parse-error-');
  await generate(pets, {
    output: workspace.path,
    name: 'Demo',
    packageName: '@acme/pets',
    readme: true,
    mode: 'full',
  });
  const readme = await readFile(join(workspace.path, 'README.md'), 'utf8');
  const [example = ''] = typescriptBlocks(readme).filter((code) =>
    code.includes('@ts-expect-error'),
  );
  assert.notEqual(example, '');
  const script = join(workspace.path, 'src', 'parse-error.ts');
  await writeFile(
    script,
    example.replaceAll(/(['"])@acme\/pets\1/g, "'./index.ts'"),
  );

  const { exitCode, stdout } = await new Command(process.execPath, [script], {
    env: process.env,
    clock: globalThis,
  }).run({ signal: t.signal });

  assert.equal(exitCode, 0);
  assert.match(stdout, /^name: /m);
});

test('the README shows no ParseError example when the first operation takes no input that can fail', async () => {
  const readme = await readmeOf({
    openapi: '3.1.0',
    info: { title: 'Demo', version: '1.0.0' },
    servers: [{ url: 'https://api.example.com' }],
    paths: {
      '/health': {
        get: {
          operationId: 'health',
          responses: { '204': { description: 'Healthy' } },
        },
      },
    },
  });

  const errorHandling = readme.slice(
    readme.indexOf('## Error Handling'),
    readme.indexOf('## API Reference'),
  );
  assert.doesNotMatch(errorHandling, /@ts-expect-error/);
  assert.doesNotMatch(errorHandling, /^### Input Validation Errors$/m);
  assert.match(errorHandling, /demo\.request\('GET \/health', \{\}\)/);
});

test('the README of a spec with no operations has no request examples', async () => {
  const readme = await readmeOf({
    openapi: '3.1.0',
    info: { title: 'Demo', version: '1.0.0' },
    servers: [{ url: 'https://api.example.com' }],
    paths: {},
  });

  assert.match(readme, /## Error Handling/);
  assert.doesNotMatch(readme, /\.request\(/);
});

test('the README logs the result itself, documents no application/empty input and no empty 422 section', async () => {
  const readme = await readmeOf(pets);

  assert.doesNotMatch(readme, /result\.data/);
  assert.match(readme, /^console\.log\(result\);?$/m);
  assert.doesNotMatch(readme, /application\/empty/);
  assert.doesNotMatch(readme, /Validation errors \(422\)/);
});

const intake: OpenAPIObject = {
  openapi: '3.1.0',
  info: { title: 'Demo', version: '1.0.0' },
  servers: [{ url: 'https://api.example.com' }],
  paths: {
    '/intake': {
      post: {
        operationId: 'submitIntake',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['kind', 'medications'],
                properties: {
                  kind: { type: 'string', const: 'intake' },
                  flag: { type: 'boolean', const: false },
                  medications: {
                    oneOf: [
                      {
                        type: 'object',
                        required: ['answer'],
                        properties: {
                          answer: { type: 'string', const: 'none' },
                        },
                      },
                      {
                        type: 'object',
                        required: ['answer', 'entries'],
                        properties: {
                          answer: { type: 'string', const: 'yes' },
                          entries: {
                            type: 'array',
                            minItems: 1,
                            items: { type: 'string' },
                          },
                        },
                      },
                      {
                        type: 'object',
                        required: ['answer'],
                        properties: {
                          answer: { type: 'string', const: 'skip' },
                        },
                      },
                    ],
                    discriminator: { propertyName: 'answer' },
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Received',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['ok'],
                  properties: { ok: { type: 'boolean', const: false } },
                },
              },
            },
          },
        },
      },
    },
  },
};

async function generated(prefix: string) {
  const workspace = await workspaceDirectory(prefix);
  await generate(intake, {
    output: workspace.path,
    name: 'Demo',
    packageName: '@acme/intake',
    readme: true,
    mode: 'full',
  });
  return workspace;
}

test('every README code block of a document with const properties type-checks against the generated SDK', async () => {
  await using workspace = await generated('readme-const-');
  const readme = await readFile(join(workspace.path, 'README.md'), 'utf8');
  const blocks = typescriptBlocks(readme).filter((code) =>
    /\b(?:demo|createDemo)\b/.test(code),
  );

  for (const [index, code] of blocks.entries()) {
    await writeFile(
      join(workspace.path, 'src', `readme-${index}.ts`),
      `${code.replaceAll(/(['"])@acme\/intake\1/g, "'./index.ts'")}\nexport {};\n`,
    );
  }
  const { diagnostics } = typecheck(join(workspace.path, 'tsconfig.json'));

  assert.ok(blocks.some((code) => code.includes("'POST /intake'")));
  assert.deepEqual(diagnostics, []);
});

test('the README documents a const as its value and a oneOf by its discriminator', async () => {
  await using workspace = await generated('readme-const-docs-');
  const readme = await readFile(join(workspace.path, 'README.md'), 'utf8');

  assert.match(readme, /^- `kind` `string` required value: "intake":$/m);
  assert.match(
    readme,
    /^- `medications` \*\*One of \(Exclusive Union\):\*\* required:\n\n\*\*Discriminator:\*\* `answer`$/m,
  );
  assert.doesNotMatch(readme, /default: "intake"/);
});

test('a const false response property is typed as the literal false', async () => {
  await using workspace = await generated('const-false-');
  await writeFile(
    join(workspace.path, 'src', 'consumer.ts'),
    [
      "import { demo } from './index.ts';",
      "const result = await demo.request('POST /intake', { kind: 'intake', medications: { answer: 'none' } });",
      'const ok: false = result.ok;',
      '// @ts-expect-error a const false is not true',
      'const wrong: true = result.ok;',
      'export { ok, wrong };',
      '',
    ].join('\n'),
  );
  const { diagnostics } = typecheck(join(workspace.path, 'tsconfig.json'));

  assert.deepEqual(diagnostics, []);
});

test('the README request snippet gives an optional const property its value', async () => {
  await using workspace = await generated('readme-optional-const-');
  const readme = await readFile(join(workspace.path, 'README.md'), 'utf8');
  const [usage = ''] = typescriptBlocks(
    readme.slice(readme.indexOf('### submitIntake')),
  );

  assert.notEqual(usage, '');
  assert.match(usage, /^ {2}"flag": false,$/m);
});

test("the README request example sends numbers that are multiples of their schema's multipleOf, within its bounds", async (t) => {
  await using workspace = await workspaceDirectory('readme-multiple-of-');
  await generate(
    {
      openapi: '3.1.0',
      info: { title: 'Doses', version: '1.0.0' },
      servers: [{ url: 'https://api.example.com' }],
      paths: {
        '/doses': {
          post: {
            operationId: 'recordDose',
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: [
                      'dose',
                      'ratio',
                      'tablets',
                      'cap',
                      'boxes',
                      'strength',
                    ],
                    properties: {
                      dose: { type: 'number', minimum: 0.7, multipleOf: 0.001 },
                      ratio: {
                        type: 'number',
                        exclusiveMinimum: 0,
                        multipleOf: 0.001,
                      },
                      tablets: { type: 'integer', minimum: 3, multipleOf: 5 },
                      cap: { type: 'number', maximum: 0.95, multipleOf: 0.1 },
                      boxes: {
                        type: 'integer',
                        exclusiveMaximum: 10,
                        multipleOf: 4,
                      },
                      strength: {
                        type: 'number',
                        exclusiveMaximum: 4.2,
                        multipleOf: 1.4,
                      },
                    },
                  },
                },
              },
            },
            responses: {
              '201': {
                description: 'The dose as recorded',
                content: { 'application/json': { schema: { type: 'object' } } },
              },
            },
          },
        },
      },
    },
    {
      output: workspace.path,
      name: 'Doses',
      packageName: '@acme/doses',
      readme: true,
      mode: 'full',
    },
  );
  const readme = await readFile(join(workspace.path, 'README.md'), 'utf8');
  const [request] = readme.match(
    /^const result = await doses\.request\('POST \/doses', [\s\S]*?\);$/m,
  ) ?? [''];
  const script = join(workspace.path, 'src', 'record-dose.ts');
  await writeFile(
    script,
    `import { createDoses } from './index.ts';
const doses = createDoses({
  baseUrl: 'https://api.example.com',
  fetch: async (request) => Response.json(await request.json(), { status: 201 }),
});
${request}
console.log(JSON.stringify(result));
`,
  );

  const { exitCode, stdout, stderr } = await new Command(
    process.execPath,
    [script],
    { env: process.env, clock: globalThis },
  ).run({ signal: t.signal });

  // The client validates the body with zod's own multipleOf and bounds
  // before it calls fetch, so a zero exit means it accepted the example.
  assert.equal(exitCode, 0, stderr);
  assert.deepStrictEqual(JSON.parse(stdout), {
    dose: 0.7,
    ratio: 1,
    tablets: 5,
    cap: 0.9,
    boxes: 8,
    strength: 2.8,
  });
});

test('the README request snippet shows the whole of an example that starts with new and holds two underscores', async () => {
  const readme = await readmeOf({
    openapi: '3.1.0',
    info: { title: 'Demo', version: '1.0.0' },
    paths: {
      '/pets': {
        post: {
          operationId: 'createPet',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name'],
                  properties: { name: { type: 'string', example: 'new a__b' } },
                },
              },
            },
          },
          responses: { '204': { description: 'Created' } },
        },
      },
    },
  });

  const [request] = readme.match(
    /^const result = await demo\.request\('POST \/pets', [\s\S]*?\);$/m,
  ) ?? [''];
  assert.match(request, /new a__b/);
});

test('the README request snippet shows an example object that has a key startsWith', async () => {
  const readme = await readmeOf({
    openapi: '3.1.0',
    info: { title: 'Demo', version: '1.0.0' },
    paths: {
      '/pets/search': {
        post: {
          operationId: 'searchPets',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name'],
                  properties: {
                    name: { type: 'object', example: { startsWith: 'Re' } },
                  },
                },
              },
            },
          },
          responses: { '204': { description: 'Searched' } },
        },
      },
    },
  });

  const [request] = readme.match(
    /^const result = await demo\.request\('POST \/pets\/search', [\s\S]*?\);$/m,
  ) ?? [''];
  assert.match(request, /"name": \{\s*"startsWith": "Re"\s*\}/);
});
