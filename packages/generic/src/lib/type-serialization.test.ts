import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { SchemaObject } from 'openapi3-ts/oas31';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze, responseAnalyzer } from '@sdk-it/generic';
import { AnalyzedDocument, analysisWorkspace } from '@sdk-it/testing';

/** Analyzes `files` and returns their document. */
async function documented(
  files: Record<string, string>,
  types?: Record<string, SchemaObject>,
): Promise<AnalyzedDocument> {
  await using workspace = await analysisWorkspace(
    'type-serialization-',
    files,
    { target: 'ES2022', strict: true },
  );
  using project = openAnalysisProject(workspace.tsconfig);
  const analysis = await analyze(project, {
    responseAnalyzer,
    ...(types ? { types } : {}),
  });
  return new AnalyzedDocument(analysis);
}

function jsonResponse(schema: unknown) {
  return {
    '200': {
      description: 'Response for 200',
      content: { 'application/json': { schema } },
    },
  };
}

describe('analyze() serializes declared types', () => {
  test('a declared tuple of literals keeps its literals, while an as-const list of values collapses to its base type', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
interface Settings {
  kinds: readonly ['a', 'b'];
}
declare function settings(): Settings;
import { imported } from './statuses.js';
const statuses = ['x', 'y'] as const;
function body() {
  return { statuses };
}
app.get('/declared', validate(() => ({})), () => {
  return output.json(settings());
});
app.get('/value', validate(() => ({})), () => {
  return output.json({ statuses });
});
app.get('/returned', validate(() => ({})), () => {
  return output.json(body());
});
app.get('/imported', validate(() => ({})), () => {
  return output.json({ imported, renamed: imported });
});
export {};
`,
      'statuses.ts': `export const imported = ['m', 'n'] as const;\n`,
    });
    const strings = { type: 'array', items: { type: 'string' } };
    const declared = document.resolve(document.body('GET /declared', 200));
    const value = document.body('GET /value', 200);
    const returned = document.body('GET /returned', 200);
    const imported = document.body('GET /imported', 200);

    assert.deepStrictEqual(document.property(declared, 'kinds'), {
      type: 'array',
      items: {
        anyOf: [
          { enum: ['a'], type: 'string' },
          { enum: ['b'], type: 'string' },
        ],
      },
    });
    assert.deepStrictEqual(document.property(value, 'statuses'), strings);
    assert.deepStrictEqual(document.property(returned, 'statuses'), strings);
    assert.deepStrictEqual(document.property(imported, 'imported'), strings);
    assert.deepStrictEqual(document.property(imported, 'renamed'), strings);
  });

  test('tuple becomes an array of its element union', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
const pair: [string, number] = ['a', 1];
app.get('/x', validate(() => ({})), () => {
  return output.json(pair);
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        type: 'array',
        items: { anyOf: [{ type: 'string' }, { type: 'number' }] },
      }),
    );
    assert.deepStrictEqual(document.componentNames(), []);
  });

  test('class instance becomes a component referenced by $ref', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
class Book {
  title = '';
  pages: number = 0;
}
app.get('/x', validate(() => ({})), () => {
  return output.json(new Book());
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({ $ref: '#/components/schemas/Book' }),
    );
    assert.deepStrictEqual(document.componentNames(), ['Book']);
    assert.deepStrictEqual(document.component('Book'), {
      type: 'object',
      properties: { pages: { type: 'number' }, title: { type: 'string' } },
      required: ['pages', 'title'],
      additionalProperties: false,
    });
  });

  test('interface keeps inherited members and references nested interfaces', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
interface Base {
  id: string;
}
interface Author {
  name: string;
}
interface Book extends Base {
  title: string;
  author: Author;
}
declare const book: Book;
app.get('/x', validate(() => ({})), () => {
  return output.json(book);
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({ $ref: '#/components/schemas/Book' }),
    );
    assert.deepStrictEqual(
      new Set(document.componentNames()),
      new Set(['Book', 'Author']),
    );
    assert.deepStrictEqual(document.component('Book'), {
      type: 'object',
      properties: {
        author: { $ref: '#/components/schemas/Author' },
        id: { type: 'string' },
        title: { type: 'string' },
      },
      required: ['author', 'id', 'title'],
      additionalProperties: false,
    });
    assert.deepStrictEqual(document.component('Author'), {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
      additionalProperties: false,
    });
  });

  test('string enum becomes a union of its member values', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
enum Role {
  Admin = 'admin',
  Reader = 'reader',
}
declare const user: { role: Role };
app.get('/x', validate(() => ({})), () => {
  return output.json(user);
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        type: 'object',
        properties: {
          role: {
            anyOf: [
              { enum: ['admin'], type: 'string' },
              { enum: ['reader'], type: 'string' },
            ],
          },
        },
        required: ['role'],
        additionalProperties: false,
      }),
    );
  });

  test('numeric enum becomes a union of its member values', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
enum Level {
  Low,
  High = 5,
}
declare const item: { level: Level };
app.get('/x', validate(() => ({})), () => {
  return output.json(item);
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        type: 'object',
        properties: {
          level: {
            anyOf: [
              { enum: [0], type: 'number' },
              { enum: [5], type: 'number' },
            ],
          },
        },
        required: ['level'],
        additionalProperties: false,
      }),
    );
  });

  test('string index signature becomes additionalProperties', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
declare const scores: { [key: string]: number };
app.get('/x', validate(() => ({})), () => {
  return output.json(scores);
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        type: 'object',
        additionalProperties: { type: 'number' },
      }),
    );
  });

  test('generic alias is inlined with its type argument substituted', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
type Page<T> = { items: T[]; total: number };
type Book = { title: string };
declare const page: Page<Book>;
app.get('/x', validate(() => ({})), () => {
  return output.json(page);
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: { title: { type: 'string' } },
              required: ['title'],
              additionalProperties: false,
            },
          },
          total: { type: 'number' },
        },
        required: ['items', 'total'],
        additionalProperties: false,
      }),
    );
    assert.deepStrictEqual(document.componentNames(), []);
  });

  test('Date becomes a date-time string', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
declare const meeting: { at: Date };
app.get('/x', validate(() => ({})), () => {
  return output.json(meeting);
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        type: 'object',
        properties: { at: { type: 'string', format: 'date-time' } },
        required: ['at'],
        additionalProperties: false,
      }),
    );
  });

  test('a type mapping writes its JSON Schema, keywords included, where the type is a property', async () => {
    const document = await documented(
      {
        'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
interface Money {
  amount: number;
  currency: string;
}
declare const price: { total: Money };
app.get('/x', validate(() => ({})), () => {
  return output.json(price);
});
export {};
`,
      },
      { Money: { type: 'string', format: 'decimal' } },
    );

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        type: 'object',
        properties: { total: { type: 'string', format: 'decimal' } },
        required: ['total'],
        additionalProperties: false,
      }),
    );
    assert.deepStrictEqual(document.componentNames(), []);
  });

  test('a type mapping applies to each item of an array of the mapped type', async () => {
    const document = await documented(
      {
        'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
interface Money {
  amount: number;
  currency: string;
}
declare const prices: { totals: Money[] };
app.get('/x', validate(() => ({})), () => {
  return output.json(prices);
});
export {};
`,
      },
      { Money: { type: 'string', format: 'decimal' } },
    );

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        type: 'object',
        properties: {
          totals: {
            type: 'array',
            items: { type: 'string', format: 'decimal' },
          },
        },
        required: ['totals'],
        additionalProperties: false,
      }),
    );
  });

  test('passing type mappings keeps the default ones: a Uint8Array stays any value', async () => {
    const document = await documented(
      {
        'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
interface Money {
  amount: number;
}
declare const file: { bytes: Uint8Array; price: Money };
app.get('/x', validate(() => ({})), () => {
  return output.json(file);
});
export {};
`,
      },
      { Money: { type: 'string' } },
    );

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        type: 'object',
        properties: { bytes: {}, price: { type: 'string' } },
        required: ['bytes', 'price'],
        additionalProperties: false,
      }),
    );
  });

  test("a caller's mapping for a type the defaults map wins over the default", async () => {
    const document = await documented(
      {
        'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
declare const file: { bytes: Uint8Array };
app.get('/x', validate(() => ({})), () => {
  return output.json(file);
});
export {};
`,
      },
      { Uint8Array: { type: 'string', format: 'binary' } },
    );

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        type: 'object',
        properties: { bytes: { type: 'string', format: 'binary' } },
        required: ['bytes'],
        additionalProperties: false,
      }),
    );
  });

  test('a type mapping is a JSON Schema object; the string forms no longer type-check', () => {
    const mappings: Parameters<typeof analyze>[1]['types'] = {
      // @ts-expect-error 'any', '#/…' and a bare type name were the string forms.
      Money: 'string',
    };
    assert.ok(mappings);
  });

  test('discriminated union keeps each variant with its literal discriminator', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
type Shape = { kind: 'circle'; radius: number } | { kind: 'square'; side: number };
declare const shape: Shape;
app.get('/x', validate(() => ({})), () => {
  return output.json(shape);
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        anyOf: [
          {
            type: 'object',
            properties: {
              kind: { enum: ['circle'], type: 'string' },
              radius: { type: 'number' },
            },
            required: ['kind', 'radius'],
            additionalProperties: false,
          },
          {
            type: 'object',
            properties: {
              kind: { enum: ['square'], type: 'string' },
              side: { type: 'number' },
            },
            required: ['kind', 'side'],
            additionalProperties: false,
          },
        ],
      }),
    );
  });

  test('property-level as const inside array items keeps its literal while siblings widen', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
app.get('/x', validate(() => ({})), () => {
  return output.json([{ status: 'active' as const, label: 'first' }]);
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        type: 'array',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string' },
            status: { enum: ['active'], type: 'string' },
          },
          required: ['label', 'status'],
          additionalProperties: false,
        },
      }),
    );
  });
});

describe('analyze() serializes response expressions', () => {
  test('nullish coalescing takes the combined type', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
declare const nickname: string | null;
app.get('/x', validate(() => ({})), () => {
  return output.json(nickname ?? 'anonymous');
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({ type: 'string' }),
    );
  });

  test('conditional takes the union of both branches', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
declare const flag: boolean;
app.get('/x', validate(() => ({})), () => {
  return output.json(flag ? 1 : 'none');
});
export {};
`,
    });

    // Members follow the branches' source order.
    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        anyOf: [
          { enum: [1], type: 'number' },
          { enum: ['none'], type: 'string' },
        ],
      }),
    );
  });

  test('non-null assertion drops undefined', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
declare const maybe: { id: string } | undefined;
app.get('/x', validate(() => ({})), () => {
  return output.json(maybe!);
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false,
      }),
    );
  });

  test('await unwraps the promise', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
declare function load(): Promise<{ id: number }>;
app.get('/x', validate(() => ({})), async () => {
  return output.json(await load());
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        type: 'object',
        properties: { id: { type: 'number' } },
        required: ['id'],
        additionalProperties: false,
      }),
    );
  });

  test('property access takes the property type', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
declare const store: { books: { title: string }[] };
app.get('/x', validate(() => ({})), () => {
  return output.json(store.books);
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        type: 'array',
        items: {
          type: 'object',
          properties: { title: { type: 'string' } },
          required: ['title'],
          additionalProperties: false,
        },
      }),
    );
  });

  test('tagged template takes the tag return type', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
declare function tag(strings: TemplateStringsArray, ...values: unknown[]): { sql: string };
app.get('/x', validate(() => ({})), () => {
  return output.json(tag\`select 1\`);
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        type: 'object',
        properties: { sql: { type: 'string' } },
        required: ['sql'],
        additionalProperties: false,
      }),
    );
  });

  test('a function reference has no JSON form, so its response schema matches no value', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
function makeBook(): { title: string } {
  return { title: '' };
}
app.get('/x', validate(() => ({})), () => {
  return output.json(makeBook);
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({ not: {} }),
    );
  });

  test('a Set or a Map is sent as {}, as JSON.stringify writes it, so it documents an object with no properties', async () => {
    const emptyObject = {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    };
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
declare function load(): {
  tags: Set<string>;
  counts: Map<string, number>;
  seen: ReadonlySet<string>;
  index: ReadonlyMap<string, number>;
};
app.get('/x', validate(() => ({})), () => {
  return output.json(load());
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        type: 'object',
        properties: {
          counts: emptyObject,
          index: emptyObject,
          seen: emptyObject,
          tags: emptyObject,
        },
        required: ['counts', 'index', 'seen', 'tags'],
        additionalProperties: false,
      }),
    );
    assert.deepStrictEqual(document.componentNames(), []);
  });

  test('a member keyed by a symbol has no JSON form, so a response documents only its string-keyed members', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
interface Tagged {
  [Symbol.toStringTag]: string;
  __typename: 'Tagged';
  name: string;
}
declare function tagged(): Tagged;
declare function inline(): { [Symbol.toStringTag]: string; name: string };
app.get('/x', validate(() => ({})), () => {
  return output.json({ tagged: tagged(), inline: inline() });
});
app.get('/y', validate(() => ({})), () => {
  return output.json({
    name: 'n',
    get [Symbol.toStringTag]() {
      return 'Literal';
    },
  });
});
export {};
`,
    });

    const body = document.body('GET /x', 200);
    const named = {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
      additionalProperties: false,
    };
    assert.deepStrictEqual(document.component('Tagged'), {
      type: 'object',
      properties: {
        __typename: { type: 'string', enum: ['Tagged'] },
        name: { type: 'string' },
      },
      required: ['__typename', 'name'],
      additionalProperties: false,
    });
    assert.deepStrictEqual(document.property(body, 'inline'), named);
    assert.deepStrictEqual(
      document.operation('GET /y').responses,
      jsonResponse({
        type: 'object',
        properties: { name: { type: 'string', enum: ['n'] } },
        required: ['name'],
        additionalProperties: false,
      }),
    );
  });

  test('a computed key documents the name the checker gives it, and a symbol key documents nothing, in an object literal and a class field', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
const key = 'id';
class Book {
  [key] = 'b1';
  title = 'Types';
}
app.get('/literal', validate(() => ({})), () => {
  return output.json({ [Symbol.toStringTag]: 'x', [key]: 1, name: 'n' });
});
app.get('/class', validate(() => ({})), () => {
  return output.json(new Book());
});
export {};
`,
    });

    assert.deepStrictEqual(
      JSON.parse(
        JSON.stringify({ [Symbol.toStringTag]: 'x', id: 1, name: 'n' }),
      ),
      { id: 1, name: 'n' },
      'JSON.stringify writes no symbol key, which the document follows',
    );
    assert.deepStrictEqual(
      document.operation('GET /literal').responses,
      jsonResponse({
        type: 'object',
        properties: {
          id: { type: 'number', enum: [1] },
          name: { type: 'string', enum: ['n'] },
        },
        required: ['id', 'name'],
        additionalProperties: false,
      }),
    );
    assert.deepStrictEqual(document.propertyNames(document.component('Book')), [
      'id',
      'title',
    ]);
  });

  test('an expression the deriver has no branch for, such as !flag, documents the type the checker gives it', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
declare const flag: boolean;
app.get('/x', validate(() => ({})), () => {
  return output.json(!flag);
});
app.get('/y', validate(() => ({})), () => {
  return output.json({ ok: true });
});
export {};
`,
    });

    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({ type: 'boolean' }),
    );
    assert.deepStrictEqual(
      document.operation('GET /y').responses,
      jsonResponse({
        type: 'object',
        properties: { ok: { enum: [true], type: 'boolean' } },
        required: ['ok'],
        additionalProperties: false,
      }),
    );
  });
});

describe('analyze() reads routes across the program', () => {
  test('routes in every source file are analyzed, nested folders included', async () => {
    await using workspace = await analysisWorkspace(
      'type-serialization-',
      {
        'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
app.get('/x', validate(() => ({})), () => {
  return output.json({ a: 1 });
});
export {};
`,
        'nested/more.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
app.get('/y', validate(() => ({})), () => {
  return output.json({ b: 'two' });
});
export {};
`,
      },
      { target: 'ES2022', strict: true },
    );
    using project = openAnalysisProject(workspace.tsconfig);
    const analysis = await analyze(project, { responseAnalyzer });
    const document = new AnalyzedDocument(analysis);

    assert.deepStrictEqual(Object.keys(analysis.paths).sort(), ['/x', '/y']);
    assert.deepStrictEqual(
      document.operation('GET /x').responses,
      jsonResponse({
        type: 'object',
        properties: { a: { enum: [1], type: 'number' } },
        required: ['a'],
        additionalProperties: false,
      }),
    );
    assert.deepStrictEqual(
      document.operation('GET /y').responses,
      jsonResponse({
        type: 'object',
        properties: { b: { enum: ['two'], type: 'string' } },
        required: ['b'],
        additionalProperties: false,
      }),
    );
  });

  test('JSDoc description keeps an inline {@link} tag as written', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
type Book = { title: string };
/**
 * @openapi getBook
 * @summary Read one book
 * @description Returns a {@link Book} by id
 */
app.get('/x', validate(() => ({})), () => {
  return output.json({ title: '' } as Book);
});
export {};
`,
    });

    assert.deepStrictEqual(document.operation('GET /x'), {
      operationId: 'getBook',
      parameters: [],
      tags: [],
      summary: 'Read one book',
      description: 'Returns a {@link Book} by id',
      responses: jsonResponse({
        type: 'object',
        properties: { title: { type: 'string' } },
        required: ['title'],
        additionalProperties: false,
      }),
    });
  });

  test('error thrown from a shared self-recursive helper is recorded on every route that calls it', async () => {
    const document = await documented({
      'index.ts': `
import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
const app = new Hono();
const output = { json: (value: unknown) => value };
class ProblemDetailsException extends Error {
  constructor(public problem: { status: number; title: string }) {
    super(problem.title);
  }
}
function ensure(depth: number): void {
  if (depth > 3) {
    throw new ProblemDetailsException({ status: 404, title: 'Not found' });
  }
  ensure(depth + 1);
}
app.get('/x', validate(() => ({})), () => {
  ensure(0);
  return output.json({ ok: true });
});
app.get('/y', validate(() => ({})), () => {
  ensure(0);
  return output.json({ ok: true });
});
export {};
`,
    });

    const expected = {
      ...jsonResponse({
        type: 'object',
        properties: { ok: { enum: [true], type: 'boolean' } },
        required: ['ok'],
        additionalProperties: false,
      }),
      '404': {
        description: 'Response for 404',
        content: {
          'application/problem+json': {
            schema: {
              type: 'object',
              properties: {
                status: { enum: [404], type: 'number' },
                title: { enum: ['Not found'], type: 'string' },
              },
              required: ['status', 'title'],
              additionalProperties: false,
            },
          },
        },
      },
    };
    assert.deepStrictEqual(document.operation('GET /x').responses, expected);
    assert.deepStrictEqual(document.operation('GET /y').responses, expected);
  });
});
