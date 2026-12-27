import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import type { OperationObject, SchemaObject } from 'openapi3-ts/oas31';

import type { AnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import {
  AnalyzedDocument,
  analysisWorkspace,
  analyzedDocument,
  typecheck,
} from '@sdk-it/testing';

const slots = `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class Refusal extends Error {
  readonly code: 'slot_taken' | 'slot_closed';
  constructor(code: 'slot_taken' | 'slot_closed') {
    super('The slot is refused.');
    this.code = code;
  }
}
/** @openapi listSlots */
app.get('/slots/:day', validate((payload) => ({
  day: { select: payload.params.day, against: z.string() },
  limit: { select: payload.query.limit, against: z.string() },
})), (c) => c.json({ slots: [{ id: 's1', room: { name: 'A' } }] }));
/** @openapi bookSlot */
app.post('/slots', validate('application/json', (payload) => ({
  id: { select: payload.body.id, against: z.string() },
})), (c) => {
  if (Math.random() > 0.5) {
    throw new Refusal(Math.random() > 0.5 ? 'slot_taken' : 'slot_closed');
  }
  return c.text('booked', 201);
});
app.onError((error, c) => {
  if (error instanceof Refusal) {
    return c.json({ cause: { code: error.code } }, 409);
  }
  return c.json({ error: 'internal' }, 500);
});
`;

/** The document that `analyze()` gives for the slots app. */
function slotsDocument() {
  return analyzedDocument({ 'route.ts': slots }, (project) =>
    analyze(project, { responseAnalyzer }),
  );
}

const failure = (message: string) => ({ name: 'AssertionError', message });

test('a value that JSON drops is refused, and the error names the path to it', () => {
  const schemas: Record<string, SchemaObject> = { Room: { type: 'string' } };
  Reflect.set(schemas, 'Slot', undefined);

  assert.throws(
    () =>
      new AnalyzedDocument({
        paths: {
          '/slots': {
            get: {
              operationId: 'listSlots',
              responses: { 200: { description: 'ok' }, 404: undefined },
            },
          },
        },
        components: {},
      }),
    failure(
      'JSON does not hold the document: paths > /slots > get > responses > 404 is undefined',
    ),
  );
  assert.throws(
    () => new AnalyzedDocument({ paths: {}, components: { schemas } }),
    failure(
      'JSON does not hold the document: components > schemas > Slot is undefined',
    ),
  );
});

test("a value that JSON cannot write is refused with JSON's own error", () => {
  const cyclic: OperationObject = {};
  cyclic['x-self'] = cyclic;
  const big: OperationObject = { 'x-limit': 1n };

  assert.throws(
    () =>
      new AnalyzedDocument({
        paths: { '/slots': { get: cyclic } },
        components: {},
      }),
    /^TypeError: Converting circular structure to JSON/,
  );
  assert.throws(
    () =>
      new AnalyzedDocument({
        paths: { '/slots': { get: big } },
        components: {},
      }),
    { name: 'TypeError', message: 'Do not know how to serialize a BigInt' },
  );
});

test('an operation is read by its method and path', async () => {
  const document = await slotsDocument();

  assert.equal(document.operation('GET /slots/{day}').operationId, 'listSlots');
  assert.throws(
    () => document.operation('PUT /slots'),
    failure(
      'the document has no operation PUT /slots; it has GET /slots/{day}, POST /slots',
    ),
  );
});

test('statuses are the ones that the operation documents', async () => {
  const document = await slotsDocument();
  const silent = new AnalyzedDocument({
    paths: { '/slots': { get: {} } },
    components: {},
  });

  assert.deepEqual(document.statuses('POST /slots'), ['201', '409', '500']);
  assert.throws(
    () => silent.statuses('GET /slots'),
    failure('GET /slots documents no responses'),
  );
});

test('a response is read by its status', async () => {
  const document = await slotsDocument();
  const referring = new AnalyzedDocument({
    paths: {
      '/slots': {
        get: { responses: { 200: { $ref: '#/components/responses/Slots' } } },
      },
    },
    components: {},
  });

  assert.deepEqual(document.response('POST /slots', 201), {
    description: 'Response for 201',
    content: {
      'text/plain': { schema: { type: 'string', enum: ['booked'] } },
    },
  });
  assert.throws(
    () => document.response('POST /slots', 404),
    failure('POST /slots documents no 404; it documents 201, 409, 500'),
  );
  assert.throws(
    () => referring.response('GET /slots', 200),
    failure(
      'GET /slots documents 200 as a reference to #/components/responses/Slots, which is not read',
    ),
  );
});

test('a body is the schema of its media type, a reference included', async () => {
  const document = await slotsDocument();

  assert.deepEqual(document.body('POST /slots', 201, 'text/plain'), {
    type: 'string',
    enum: ['booked'],
  });
  assert.deepEqual(document.body('POST /slots', 500), {
    $ref: '#/components/schemas/validate500_application_json',
  });
  assert.throws(
    () => document.body('POST /slots', 201),
    failure(
      'the 201 of POST /slots has no application/json body; it has text/plain',
    ),
  );
});

test('a request body is the schema of its media type', async () => {
  const document = await slotsDocument();

  assert.deepEqual(
    document.propertyNames(document.requestBody('POST /slots')),
    ['id'],
  );
  assert.throws(
    () => document.requestBody('POST /slots', 'text/plain'),
    failure(
      'the request of POST /slots has no text/plain body; it has application/json',
    ),
  );
  assert.throws(
    () => document.requestBody('GET /slots/{day}'),
    failure('GET /slots/{day} documents no request body'),
  );
});

test('a parameter is read by its location and name', async () => {
  const document = await slotsDocument();

  assert.equal(
    document.parameter('GET /slots/{day}', 'path', 'day').required,
    true,
  );
  assert.throws(
    () => document.parameter('GET /slots/{day}', 'query', 'day'),
    failure(
      'GET /slots/{day} has no parameter query day; it has path day, query limit',
    ),
  );
  assert.throws(
    () => document.parameter('POST /slots', 'query', 'day'),
    failure('POST /slots has no parameter query day; it has none'),
  );
});

test('a request body and a parameter are read through a reference', () => {
  const document = new AnalyzedDocument({
    paths: {
      '/slots': {
        post: {
          parameters: [{ $ref: '#/components/parameters/Day' }],
          requestBody: { $ref: '#/components/requestBodies/Slot' },
        },
      },
    },
    components: {
      parameters: { Day: { name: 'day', in: 'query' } },
      requestBodies: {
        Slot: { content: { 'application/json': { schema: { type: 'null' } } } },
      },
    },
  });

  assert.deepEqual(document.requestBody('POST /slots'), { type: 'null' });
  assert.deepEqual(document.parameter('POST /slots', 'query', 'day'), {
    name: 'day',
    in: 'query',
  });
});

test('a parameter that an operation lists twice is refused, and one name in two locations is not', () => {
  const page = { name: 'page', in: 'query' } as const;
  const document = new AnalyzedDocument({
    paths: {
      '/slots': {
        get: { parameters: [page, { $ref: '#/components/parameters/Page' }] },
        post: { parameters: [page, { name: 'page', in: 'header' }] },
      },
    },
    components: {
      parameters: { Page: { ...page, schema: { type: 'integer' } } },
    },
  });

  assert.throws(
    () => document.parameter('GET /slots', 'query', 'page'),
    failure('GET /slots has the parameter query page twice'),
  );
  assert.deepEqual(document.parameter('POST /slots', 'query', 'page'), page);
});

test('a body without a schema is not read', () => {
  const document = new AnalyzedDocument({
    paths: {
      '/slots': {
        post: { requestBody: { content: { 'application/json': {} } } },
      },
    },
    components: {},
  });

  assert.throws(
    () => document.requestBody('POST /slots'),
    failure(
      'the request of POST /slots has no application/json body with a schema',
    ),
  );
});

test('a component is read by its name', async () => {
  const document = await slotsDocument();

  assert.deepEqual(
    document.propertyNames(document.component('validate500_application_json')),
    ['error'],
  );
  assert.throws(
    () => document.component('Slot'),
    /^AssertionError \[ERR_ASSERTION\]: the document has no component Slot; it has .*validate500_application_json/,
  );
});

test('componentNames are the components that the document has', async () => {
  const document = await analyzedDocument(
    {
      'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
interface Node { id: string; next: Node | null }
declare const node: Node;
/** @openapi getNode */
app.get('/node', validate(() => ({})), (c) => c.json(node));
`,
    },
    (project) => analyze(project, { responseAnalyzer }),
  );
  const bare = new AnalyzedDocument({ paths: {}, components: {} });

  assert.ok(document.componentNames().includes('Node'));
  assert.ok(!document.componentNames().includes('Tree'));
  assert.deepEqual(bare.componentNames(), []);
});

test('a component that is only a reference is refused', () => {
  const document = new AnalyzedDocument({
    paths: {},
    components: {
      schemas: {
        Slot: { $ref: '#/components/schemas/Room' },
        Room: { type: 'string' },
      },
    },
  });

  assert.throws(
    () => document.component('Slot'),
    failure(
      'the component Slot is a reference to #/components/schemas/Room; resolve it first',
    ),
  );
});

test('inline gives a schema that is written in place, and refuses a reference', async () => {
  const document = await slotsDocument();
  const inline = document.body('GET /slots/{day}', 200);

  assert.equal(document.inline(inline), inline);
  assert.throws(
    () => document.inline(document.body('POST /slots', 500)),
    failure(
      'the schema is a reference to #/components/schemas/validate500_application_json; resolve it first',
    ),
  );
});

test('resolve gives what a reference points at, and an inline schema itself', async () => {
  const document = await slotsDocument();
  const inline = document.body('GET /slots/{day}', 200);

  assert.equal(
    document.resolve(document.body('POST /slots', 500)),
    document.component('validate500_application_json'),
  );
  assert.equal(document.resolve(inline), inline);
  assert.throws(
    () => document.resolve({ $ref: '#/components/schemas/Slot' }),
    /Unresolved \$ref #\/components\/schemas\/Slot/,
  );
});

test('a property is read through the properties that hold it', async () => {
  const document = await slotsDocument();
  const body = document.body('GET /slots/{day}', 200);
  const slot = document.items(document.property(body, 'slots'));

  assert.deepEqual(document.propertyNames(slot), ['id', 'room']);
  assert.deepEqual(document.property(slot, 'room', 'name'), {
    type: 'string',
  });
  assert.throws(
    () => document.property(slot, 'toString'),
    failure('the schema has no property toString; it has id, room'),
  );
  assert.throws(
    () => document.property(slot, 'room', 'floor'),
    failure('room has no property floor; it has name'),
  );
  assert.throws(
    () => document.property(slot, 'id', 'name'),
    failure('id has no properties; it has type'),
  );
  assert.throws(
    () => document.propertyNames({ type: 'string' }),
    failure('the schema has no properties; it has type'),
  );
});

test('items are the schema of the entries of an array', async () => {
  const document = await slotsDocument();
  const body = document.body('GET /slots/{day}', 200);

  assert.deepEqual(
    document.propertyNames(document.items(document.property(body, 'slots'))),
    ['id', 'room'],
  );
  assert.throws(
    () => document.items({ type: 'string' }),
    failure('the schema has no items; it has type'),
  );
});

test('members are one level of a union, under the keyword that the document writes', async () => {
  const document = await slotsDocument();
  const refused = document.body('POST /slots', 409);

  assert.deepEqual(
    document
      .members(refused, 'oneOf')
      .map((member) => document.property(member, 'cause', 'code')),
    [
      { type: 'string', enum: ['slot_closed'] },
      { type: 'string', enum: ['slot_taken'] },
    ],
  );
  assert.throws(
    () => document.members(refused, 'anyOf'),
    failure('the schema has no anyOf; it has oneOf'),
  );
});

test('branches are every alternative of nested unions and references, or the schema itself', async () => {
  const document = await slotsDocument();
  const failed = document.body('POST /slots', 500);
  const text = { type: 'string' } as const;

  assert.deepEqual(
    document.branches({
      oneOf: [failed, { anyOf: [text, { type: 'null' }] }],
    }),
    [
      { type: 'null' },
      document.component('validate500_application_json'),
      text,
    ],
  );
  assert.deepEqual(document.branches(text), [text]);
});

test('branches split a type array, as the analyzer writes a nullable or a union of plain types', async () => {
  const document = await analyzedDocument(
    {
      'route.ts': `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi createNote */
app.post('/notes', validate('application/json', (payload) => ({
  title: { select: payload.body.title, against: z.string().nullable() },
  label: { select: payload.body.label, against: z.string().nullish() },
  rank: { select: payload.body.rank, against: z.union([z.string(), z.number()]) },
})), (c) => c.json({ ok: true }));
`,
    },
    (project) => analyze(project, { responseAnalyzer }),
  );
  const body = document.requestBody('POST /notes');

  assert.deepEqual(document.inline(document.property(body, 'title')).type, [
    'string',
    'null',
  ]);
  assert.deepEqual(document.branches(document.property(body, 'title')), [
    { type: 'null' },
    { type: 'string' },
  ]);
  assert.deepEqual(document.branches(document.property(body, 'label')), [
    { type: 'null' },
    { type: 'string' },
  ]);
  assert.deepEqual(document.branches(document.property(body, 'rank')), [
    { type: 'number' },
    { type: 'string' },
  ]);
  assert.deepEqual(
    document.branches({ type: ['string', 'null'], description: 'A title' }),
    [
      { type: 'null', description: 'A title' },
      { type: 'string', description: 'A title' },
    ],
  );
});

test('literals are the enum values of every branch', async () => {
  const document = await slotsDocument();
  const codes = document
    .members(document.body('POST /slots', 409), 'oneOf')
    .map((member) => document.property(member, 'cause', 'code'));

  assert.deepEqual(document.literals({ anyOf: codes }), [
    'slot_closed',
    'slot_taken',
  ]);
  assert.throws(
    () => document.literals({ anyOf: [...codes, { type: 'null' }] }),
    failure('a branch of the schema has no enum; it has type'),
  );
});

const text = { type: 'string' } as const;

void test.each(
  Object.entries({ 'the same object': text, 'a copy': { ...text } }),
  ([label, repeat]) =>
    test(`a union that holds a member twice is refused (${label})`, () => {
      const document = new AnalyzedDocument({ paths: {}, components: {} });
      const none = { type: 'null' } as const;

      assert.throws(
        () => document.members({ oneOf: [text, none, repeat] }, 'oneOf'),
        failure(
          'the oneOf members of the schema repeat {"type":"string"}, at 0 and 2',
        ),
      );
      assert.throws(
        () => document.branches({ anyOf: [text, none, repeat] }),
        failure(
          'the members of a union in the schema repeat {"type":"string"}, at 0 and 2',
        ),
      );
      assert.throws(
        () => document.branches({ anyOf: [none, { oneOf: [text, repeat] }] }),
        failure(
          'the members of a union in the schema repeat {"type":"string"}, at 0 and 1',
        ),
      );
    }),
);

const repeats: Record<string, { schema: SchemaObject; repeat: string }> = {
  'one reference twice': {
    schema: {
      oneOf: [
        { $ref: '#/components/schemas/Unit' },
        { $ref: '#/components/schemas/Size' },
        { $ref: '#/components/schemas/Unit' },
      ],
    },
    repeat:
      '{"$ref":"#/components/schemas/Unit"}, at 0 (#/components/schemas/Unit) and 2 (#/components/schemas/Unit)',
  },
  'a reference beside a copy of its target': {
    schema: {
      oneOf: [
        { $ref: '#/components/schemas/Unit' },
        { enum: ['kg'], type: 'string' },
      ],
    },
    repeat:
      '{"enum":["kg"],"type":"string"}, at 0 (#/components/schemas/Unit) and 1',
  },
  'a copy of a union beside the reference to it': {
    schema: {
      anyOf: [
        { anyOf: [{ enum: ['s'] }, { enum: ['m'] }] },
        { $ref: '#/components/schemas/Size' },
      ],
    },
    repeat:
      '{"$ref":"#/components/schemas/Size"}, at 0 and 1 (#/components/schemas/Size)',
  },
};

void test.each(Object.entries(repeats), ([label, { schema, repeat }]) =>
  test(`a repeat through a reference is refused, and the reference is named (${label})`, () => {
    const document = new AnalyzedDocument({
      paths: {},
      components: {
        schemas: {
          Unit: { type: 'string', enum: ['kg'] },
          Size: { anyOf: [{ enum: ['s'] }, { enum: ['m'] }] },
        },
      },
    });
    const refusal = failure(
      `the members of a union in the schema repeat ${repeat}`,
    );

    assert.throws(() => document.branches(schema), refusal);
    assert.throws(() => document.literals(schema), refusal);
  }),
);

test('two different members that share a shape or a value are no repeat, as the analyzer writes them', async () => {
  const document = await analyzedDocument(
    {
      'route.ts': `import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
interface Cat { id: string }
interface Dog { id: string }
class Hen { id = '' }
class Owl { id = '' }
declare function pets(): { pet: Cat | Dog; bird: Hen | Owl };
declare function cat(): Cat;
declare function dog(): Dog;
/** @openapi listPets */
app.get('/pets', validate(() => ({})), (c) => c.json(pets()));
/** @openapi getPet */
app.get('/pet', validate((payload) => ({
  kind: { select: payload.query.kind, against: z.string() },
})), (c) => {
  if (c.req.header('x-cat')) return c.json(cat());
  return c.json(dog());
});
/** @openapi createPet */
app.post('/pets', validate('application/json', (payload) => ({
  size: { select: payload.body.size, against: z.union([z.enum(['s', 'm']), z.enum(['m', 'l'])]) },
  label: { select: payload.body.label, against: z.union([z.string().default('a').nullable(), z.null()]) },
})), (c) => c.json({ ok: true }));
`,
    },
    (project) => analyze(project, { responseAnalyzer }),
  );
  const list = document.body('GET /pets', 200);
  const created = document.requestBody('POST /pets');
  const shape = {
    type: 'object',
    properties: { id: { type: 'string' } },
    required: ['id'],
    additionalProperties: false,
  };

  assert.deepEqual(document.members(document.property(list, 'pet'), 'anyOf'), [
    { $ref: '#/components/schemas/Cat' },
    { $ref: '#/components/schemas/Dog' },
  ]);
  assert.deepEqual(document.branches(document.property(list, 'pet')), [
    shape,
    shape,
  ]);
  assert.deepEqual(document.branches(document.property(list, 'bird')), [
    shape,
    shape,
  ]);
  assert.deepEqual(document.branches(document.body('GET /pet', 200)), [
    shape,
    shape,
  ]);
  assert.deepEqual(document.literals(document.property(created, 'size')), [
    'l',
    'm',
    'm',
    's',
  ]);
  assert.deepEqual(document.branches(document.property(created, 'label')), [
    { type: 'null' },
    { type: 'null' },
    { type: 'string', default: 'a' },
  ]);
});

test('members and branches come in one order, however the document writes the union: null, the references by name, then the schemas in place by their JSON text', () => {
  const cat = { type: 'string' } as const;
  const dog = { type: 'integer' } as const;
  const document = new AnalyzedDocument({
    paths: {},
    components: { schemas: { Cat: cat, Dog: dog } },
  });
  const none = { type: 'null' } as const;
  const toCat = { $ref: '#/components/schemas/Cat' };
  const toDog = { $ref: '#/components/schemas/Dog' };
  const m: SchemaObject = { type: 'string', enum: ['m'] };
  const s: SchemaObject = { enum: ['s'], type: 'string' };
  const list: SchemaObject = { items: { type: 'string' }, type: 'array' };
  const written = [list, s, toDog, m, none, toCat];

  for (const oneOf of [written, written.toReversed()]) {
    assert.deepEqual(document.members({ oneOf }, 'oneOf'), [
      none,
      toCat,
      toDog,
      m,
      s,
      list,
    ]);
    assert.deepEqual(document.branches({ oneOf }), [
      none,
      cat,
      dog,
      m,
      s,
      list,
    ]);
  }
});

test('a reference at two levels of a union is there twice in its branches, side by side', () => {
  const session = { type: 'object', properties: {} } as const;
  const document = new AnalyzedDocument({
    paths: {},
    components: { schemas: { Session: session } },
  });
  const none = { type: 'null' } as const;
  const reference = { $ref: '#/components/schemas/Session' };

  assert.deepEqual(
    document.branches({
      oneOf: [reference, { oneOf: [none, reference] }],
    }),
    [none, session, session],
  );
});

test('literals come in one order, however the document writes them: null, false, true, the numbers, the strings by code unit, then the rest by its JSON text', () => {
  const document = new AnalyzedDocument({ paths: {}, components: {} });
  const written: SchemaObject[] = [
    { enum: ['b', 'a b', 'B', 'a'] },
    { enum: [{ unit: 'kg' }, 10, 9, -1] },
    { enum: [true, null, [2], false, 9] },
  ];

  for (const anyOf of [written, written.toReversed()]) {
    assert.deepEqual(document.literals({ anyOf }), [
      null,
      false,
      true,
      -1,
      9,
      9,
      10,
      'B',
      'a',
      'a b',
      'b',
      [2],
      { unit: 'kg' },
    ]);
  }
});

test('a value that is there twice in one enum, and a type twice in one type array, are refused', () => {
  const document = new AnalyzedDocument({ paths: {}, components: {} });

  assert.throws(
    () => document.literals({ anyOf: [{ enum: ['lb', 'kg', 'kg'] }] }),
    failure('the values of an enum in the schema repeat "kg", at 1 and 2'),
  );
  assert.throws(
    () => document.branches({ type: ['string', 'null', 'string'] }),
    failure(
      'the types of a type array in the schema repeat "string", at 0 and 2',
    ),
  );
});

test('the literals of a type array are there once, though it has a branch for each type', () => {
  const document = new AnalyzedDocument({ paths: {}, components: {} });

  assert.deepEqual(
    document.literals({ type: ['string', 'null'], enum: ['kg', null] }),
    [null, 'kg'],
  );
  assert.deepEqual(
    document.branches({ type: ['string', 'null'], enum: ['kg', null] }),
    [
      { type: 'null', enum: ['kg', null] },
      { type: 'string', enum: ['kg', null] },
    ],
  );
});

test('a read into a schema refuses a reference and says to resolve it', async () => {
  const document = await slotsDocument();
  const reference = document.body('POST /slots', 500);
  const refusal = failure(
    'the schema is a reference to #/components/schemas/validate500_application_json; resolve it first',
  );

  assert.throws(() => document.property(reference, 'error'), refusal);
  assert.throws(() => document.propertyNames(reference), refusal);
  assert.throws(() => document.items(reference), refusal);
  assert.throws(() => document.members(reference, 'oneOf'), refusal);
  assert.throws(
    () =>
      document.property(
        { type: 'object', properties: { failure: reference } },
        'failure',
        'error',
      ),
    failure(
      'failure is a reference to #/components/schemas/validate500_application_json; resolve it first',
    ),
  );
});

test('analyzedDocument gives the document of the app, and leaves no app and no open project behind', async () => {
  const opened: { project: AnalysisProject; route: string }[] = [];

  const document = await analyzedDocument({ 'route.ts': slots }, (project) => {
    const route = project.program
      .getSourceFileNames()
      .find((name) => name.endsWith('/route.ts'));
    assert.ok(route, 'the project holds route.ts');
    assert.ok(existsSync(route));
    opened.push({ project, route });
    return analyze(project, { responseAnalyzer });
  });

  assert.equal(opened.length, 1);
  for (const { project, route } of opened) {
    assert.ok(!existsSync(dirname(route)));
    assert.throws(() => project.program.getSourceFileNames(), /closed/);
  }
  assert.deepEqual(document.statuses('POST /slots'), ['201', '409', '500']);
});

test('an endpoint names a method and a path, and a property has a name', async () => {
  await using workspace = await analysisWorkspace('analyzed-document-types-', {
    'consumer.ts': `import { AnalyzedDocument } from '@sdk-it/testing';
export const document = new AnalyzedDocument({ paths: {}, components: {} });
export const names = () => document.property({}, 'cause', 'code');
export const statuses = () => document.statuses('GET /slots');
// @ts-expect-error a property is read by its name.
export const nameless = () => document.property({});
// @ts-expect-error a method is written in capitals.
export const lowercase = () => document.statuses('get /slots');
// @ts-expect-error a path starts with a slash.
export const pathless = () => document.statuses('GET slots');
`,
  });

  assert.deepEqual(typecheck(workspace.tsconfig).diagnostics, []);
});
