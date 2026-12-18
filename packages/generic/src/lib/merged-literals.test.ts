import type { Hono } from 'hono';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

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
  await using dir = await analysisWorkspace('merged-literals-', {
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
  const rejected = responses.filter(
    (body) => !z.fromJSONSchema(schema).safeParse(body).success,
  );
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
  return { responses, schema, rejected, diagnostics };
}

test('a conditional of two object literals documents both literals', async () => {
  const { responses, schema, rejected, diagnostics } = await prove(
    `app.get('/inline', validate(() => ({})), (c) =>
  c.json(c.req.query('b') === undefined ? { kind: 'a' } : { kind: 'b' }),
);`,
    ['/inline', '/inline?b=1'],
    `const value = await client.request('GET /inline', {});
const kinds: (typeof value.kind)[] = ['a', 'b'];
void kinds;`,
  );

  assert.deepEqual(responses, [{ kind: 'a' }, { kind: 'b' }]);
  assert.deepEqual(
    { rejected, diagnostics },
    { rejected: [], diagnostics: [] },
    JSON.stringify(schema),
  );
});

test('a function returning one of two object literals documents both literals', async () => {
  const { responses, schema, rejected, diagnostics } = await prove(
    `function either(b: boolean) {
  return b ? { kind: 'b' } : { kind: 'a' };
}
app.get('/either', validate(() => ({})), (c) =>
  c.json(either(c.req.query('b') !== undefined)),
);`,
    ['/either', '/either?b=1'],
    `const value = await client.request('GET /either', {});
const kinds: (typeof value.kind)[] = ['a', 'b'];
void kinds;`,
  );

  assert.deepEqual(responses, [{ kind: 'a' }, { kind: 'b' }]);
  assert.deepEqual(
    { rejected, diagnostics },
    { rejected: [], diagnostics: [] },
    JSON.stringify(schema),
  );
});

test('a function with two return statements documents both literals', async () => {
  const { responses, schema, rejected, diagnostics } = await prove(
    `function either(b: boolean) {
  if (b) {
    return { kind: 'b' };
  }
  return { kind: 'a' };
}
app.get('/returns', validate(() => ({})), (c) =>
  c.json(either(c.req.query('b') !== undefined)),
);`,
    ['/returns', '/returns?b=1'],
    `const value = await client.request('GET /returns', {});
const kinds: (typeof value.kind)[] = ['a', 'b'];
void kinds;`,
  );

  assert.deepEqual(responses, [{ kind: 'a' }, { kind: 'b' }]);
  assert.deepEqual(
    { rejected, diagnostics },
    { rejected: [], diagnostics: [] },
    JSON.stringify(schema),
  );
});

test('a generic property with one candidate keeps its literal, and the generic body keeps its own', async () => {
  const { responses, schema, rejected, diagnostics } = await prove(
    `class A { toJSON() { return { kind: 'a' }; } }
function ok<T>(data: T) {
  return { status: 'ok', data };
}
app.get('/ok', validate(() => ({})), (c) => c.json(ok(new A().toJSON())));`,
    ['/ok'],
    `const value = await client.request('GET /ok', {});
const status: 'ok' = value.status;
const kind: 'a' = value.data.kind;
void [status, kind];`,
  );

  assert.deepEqual(responses, [{ status: 'ok', data: { kind: 'a' } }]);
  assert.deepEqual(
    { rejected, diagnostics },
    { rejected: [], diagnostics: [] },
    JSON.stringify(schema),
  );
});

test('a direct method call keeps the literal of the object it returns', async () => {
  const { responses, schema, rejected, diagnostics } = await prove(
    `class A { toJSON() { return { kind: 'a' }; } }
app.get('/own', validate(() => ({})), (c) => c.json(new A().toJSON()));`,
    ['/own'],
    `const value = await client.request('GET /own', {});
const kind: 'a' = value.kind;
void kind;`,
  );

  assert.deepEqual(responses, [{ kind: 'a' }]);
  assert.deepEqual(
    { rejected, diagnostics },
    { rejected: [], diagnostics: [] },
    JSON.stringify(schema),
  );
});

test('a method called on a union receiver documents exactly each member literal', async () => {
  const { responses, schema, rejected, diagnostics } = await prove(
    `class A { toJSON() { return { kind: 'a' }; } }
class B { toJSON() { return { kind: 'b' }; } }
app.get('/union', validate(() => ({})), (c) => {
  const reading: A | B = c.req.query('b') === undefined ? new A() : new B();
  return c.json(reading.toJSON());
});`,
    ['/union', '/union?b=1'],
    `const value = await client.request('GET /union', {});
const kind: 'a' | 'b' = value.kind;
const kinds: (typeof value.kind)[] = ['a', 'b'];
void [kind, kinds];`,
  );

  assert.deepEqual(responses, [{ kind: 'a' }, { kind: 'b' }]);
  assert.deepEqual(
    { rejected, diagnostics },
    { rejected: [], diagnostics: [] },
    JSON.stringify(schema),
  );
});

test('an array of two object literals admits both values', async () => {
  const { responses, schema, rejected, diagnostics } = await prove(
    `const list = [{ kind: 'a' }, { kind: 'b' }];
app.get('/list', validate(() => ({})), (c) => c.json(list));`,
    ['/list'],
    `const value = await client.request('GET /list', {});
const kinds: (typeof value)[number]['kind'][] = ['a', 'b'];
void kinds;`,
  );

  assert.deepEqual(responses, [[{ kind: 'a' }, { kind: 'b' }]]);
  assert.deepEqual(
    { rejected, diagnostics },
    { rejected: [], diagnostics: [] },
    JSON.stringify(schema),
  );
});

test('a value bound to a const documents both literals', async () => {
  const { responses, schema, rejected, diagnostics } = await prove(
    `function either(b: boolean) {
  return b ? { kind: 'b' } : { kind: 'a' };
}
app.get('/bound', validate(() => ({})), (c) => {
  const value = either(c.req.query('b') !== undefined);
  return c.json(value);
});`,
    ['/bound', '/bound?b=1'],
    `const value = await client.request('GET /bound', {});
const kinds: (typeof value.kind)[] = ['a', 'b'];
void kinds;`,
  );

  assert.deepEqual(responses, [{ kind: 'a' }, { kind: 'b' }]);
  assert.deepEqual(
    { rejected, diagnostics },
    { rejected: [], diagnostics: [] },
    JSON.stringify(schema),
  );
});

test('a property whose value is a merged call documents both literals', async () => {
  const { responses, schema, rejected, diagnostics } = await prove(
    `function either(b: boolean) {
  return b ? { kind: 'b' } : { kind: 'a' };
}
app.get('/property', validate(() => ({})), (c) =>
  c.json({ result: either(c.req.query('b') !== undefined) }),
);`,
    ['/property', '/property?b=1'],
    `const value = await client.request('GET /property', {});
const kinds: (typeof value.result.kind)[] = ['a', 'b'];
void kinds;`,
  );

  assert.deepEqual(responses, [
    { result: { kind: 'a' } },
    { result: { kind: 'b' } },
  ]);
  assert.deepEqual(
    { rejected, diagnostics },
    { rejected: [], diagnostics: [] },
    JSON.stringify(schema),
  );
});

test('a map callback that returns one object literal keeps its literal', async () => {
  const { responses, schema, rejected, diagnostics } = await prove(
    `app.get('/rows', validate(() => ({})), (c) =>
  c.json([1, 2].map((id) => ({ type: 'patient', id }))),
);`,
    ['/rows'],
    `const value = await client.request('GET /rows', {});
const types: 'patient'[] = value.map((row) => row.type);
void types;`,
  );

  assert.deepEqual(responses, [
    [
      { type: 'patient', id: 1 },
      { type: 'patient', id: 2 },
    ],
  ]);
  assert.deepEqual(
    { rejected, diagnostics },
    { rejected: [], diagnostics: [] },
    JSON.stringify(schema),
  );
});

test('a type parameter inferred from a union argument documents every member literal', async () => {
  const { responses, schema, rejected, diagnostics } = await prove(
    `class A { toJSON() { return { kind: 'a' }; } }
class B { toJSON() { return { kind: 'b' }; } }
function pick<Json>(result: { toJSON(): Json }): Json {
  return result.toJSON();
}
app.get('/pick', validate(() => ({})), (c) => {
  const reading: A | B = c.req.query('b') === undefined ? new A() : new B();
  return c.json(pick(reading));
});`,
    ['/pick', '/pick?b=1'],
    `const value = await client.request('GET /pick', {});
const kinds: (typeof value.kind)[] = ['a', 'b'];
void kinds;`,
  );

  assert.deepEqual(responses, [{ kind: 'a' }, { kind: 'b' }]);
  assert.deepEqual(
    { rejected, diagnostics },
    { rejected: [], diagnostics: [] },
    JSON.stringify(schema),
  );
});

test('a type parameter inferred from one non-union argument keeps its literal', async () => {
  const { responses, schema, rejected, diagnostics } = await prove(
    `class A { toJSON() { return { kind: 'a' }; } }
function pick<Json>(result: { toJSON(): Json }): Json {
  return result.toJSON();
}
app.get('/single', validate(() => ({})), (c) => c.json(pick(new A())));`,
    ['/single'],
    `const value = await client.request('GET /single', {});
const kind: 'a' = value.kind;
void kind;`,
  );

  assert.deepEqual(responses, [{ kind: 'a' }]);
  assert.deepEqual(
    { rejected, diagnostics },
    { rejected: [], diagnostics: [] },
    JSON.stringify(schema),
  );
});

test('an element of an array of two object literals admits both values', async () => {
  const { responses, schema, rejected, diagnostics } = await prove(
    `const list = [{ kind: 'a' }, { kind: 'b' }];
app.get('/element', validate(() => ({})), (c) =>
  c.json(list[c.req.query('b') === undefined ? 0 : 1]),
);`,
    ['/element', '/element?b=1'],
    `const value = await client.request('GET /element', {});
const kinds: (typeof value.kind)[] = ['a', 'b'];
void kinds;`,
  );

  assert.deepEqual(responses, [{ kind: 'a' }, { kind: 'b' }]);
  assert.deepEqual(
    { rejected, diagnostics },
    { rejected: [], diagnostics: [] },
    JSON.stringify(schema),
  );
});

test('a body-less generic signature fed two object literals for one type parameter admits both', async () => {
  const { responses, schema, rejected, diagnostics } = await prove(
    `function both<T>(a: T, b: T, pickB: boolean): T;
function both(a: unknown, b: unknown, pickB: boolean) {
  return pickB ? b : a;
}
app.get('/both', validate(() => ({})), (c) =>
  c.json(both({ kind: 'a' }, { kind: 'b' }, c.req.query('b') !== undefined)),
);`,
    ['/both', '/both?b=1'],
    `const value = await client.request('GET /both', {});
const kinds: (typeof value.kind)[] = ['a', 'b'];
void kinds;`,
  );

  assert.deepEqual(responses, [{ kind: 'a' }, { kind: 'b' }]);
  assert.deepEqual(
    { rejected, diagnostics },
    { rejected: [], diagnostics: [] },
    JSON.stringify(schema),
  );
});

test('an inferred union of object literals documents each variant with its own fields only', async () => {
  const { responses, schema, rejected, diagnostics } = await prove(
    `function attempt(b: boolean) {
  return b ? { kind: 'b', b: 'x' } : { kind: 'a', a: 1 };
}
app.get('/variants', validate(() => ({})), (c) =>
  c.json(attempt(c.req.query('b') !== undefined)),
);`,
    ['/variants', '/variants?b=1'],
    `const value = await client.request('GET /variants', {});
if (value.kind === 'a') {
  const a: number = value.a;
  // @ts-expect-error the a variant has no b.
  void value.b;
  void a;
}`,
  );

  assert.deepEqual(responses, [
    { kind: 'a', a: 1 },
    { kind: 'b', b: 'x' },
  ]);
  assert.deepEqual(
    { rejected, diagnostics },
    { rejected: [], diagnostics: [] },
    JSON.stringify(schema),
  );
});

test('a conditional branch that reads a narrowed property documents the narrowed type', async () => {
  const { responses, schema, rejected, diagnostics } = await prove(
    `app.get('/note', validate(() => ({})), (c) => {
  const m: Record<string, unknown> = c.req.query('n') === undefined ? {} : { note: 'hi' };
  return c.json({ note: typeof m.note === 'string' ? m.note : null });
});`,
    ['/note', '/note?n=1'],
    `const value = await client.request('GET /note', {});
const note: string | null = value.note;
// @ts-expect-error a note is never a number.
const wrong: number = value.note;
void [note, wrong];`,
  );

  assert.deepEqual(responses, [{ note: null }, { note: 'hi' }]);
  assert.deepEqual(
    { rejected, diagnostics },
    { rejected: [], diagnostics: [] },
    JSON.stringify(schema),
  );
});
