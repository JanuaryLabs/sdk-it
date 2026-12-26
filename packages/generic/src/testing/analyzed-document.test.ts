import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';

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
  day: payload.params('day', z.string()),
  limit: payload.query('limit', z.string()),
})), (c) => c.json({ slots: [{ id: 's1', room: { name: 'A' } }] }));
/** @openapi bookSlot */
app.post('/slots', validate('application/json', (payload) => ({
  id: payload.body('id', z.string()),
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
    failure('GET /slots documents 200 with no response object'),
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
      document.component('validate500_application_json'),
      text,
      { type: 'null' },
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
  title: payload.body('title', z.string().nullable()),
  label: payload.body('label', z.string().nullish()),
  rank: payload.body('rank', z.union([z.string(), z.number()])),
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
    { type: 'string' },
    { type: 'null' },
  ]);
  assert.deepEqual(document.branches(document.property(body, 'label')), [
    { type: 'string' },
    { type: 'null' },
  ]);
  assert.deepEqual(document.branches(document.property(body, 'rank')), [
    { type: 'string' },
    { type: 'number' },
  ]);
  assert.deepEqual(
    document.branches({ type: ['string', 'null'], description: 'A title' }),
    [
      { type: 'string', description: 'A title' },
      { type: 'null', description: 'A title' },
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
