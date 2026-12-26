import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';
import { cp } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import {
  AnalyzedDocument,
  analysisWorkspace,
  analyzedDocument,
} from '@sdk-it/testing';

/** Analyzes the app of `files` and returns its document. */
function documented(files: Record<string, string>): Promise<AnalyzedDocument> {
  return analyzedDocument(files, (project) =>
    analyze(project, { responseAnalyzer }),
  );
}

const user = `export interface User {
  /** The user's id. */
  id: string;
  /**
   * The display name.
   * @deprecated Use handle.
   */
  name: string;
  /** Never sent. */
  password: string;
}
`;

/** The document of an app whose `GET /user` answers a value of type `returned`. */
function userDocument(returned: string): Promise<AnalyzedDocument> {
  return documented({
    'user.ts': user,
    'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
import type { User } from './user.ts';

export const app = new Hono();

declare const body: ${returned};

/** @openapi readUser */
app.get('/user', validate(() => ({})), (c) => c.json(body));
`,
  });
}

test('a property read directly from its interface carries its JSDoc', async () => {
  const document = await userDocument('User');

  const body = document.resolve(document.body('GET /user', 200));
  assert.deepStrictEqual(document.property(body, 'id'), {
    type: 'string',
    description: "The user's id.",
  });
  assert.deepStrictEqual(document.property(body, 'name'), {
    type: 'string',
    description: 'The display name.',
    deprecated: true,
  });
});

void test.each(
  [
    "Pick<User, 'id' | 'name'>",
    "Omit<User, 'password'>",
    'Partial<User>',
    'Readonly<User>',
  ],
  (mapped) =>
    test(`a property of ${mapped} carries its source member's JSDoc`, async () => {
      const document = await userDocument(mapped);

      const body = document.body('GET /user', 200);
      assert.deepStrictEqual(document.property(body, 'id'), {
        type: 'string',
        description: "The user's id.",
      });
      assert.deepStrictEqual(document.property(body, 'name'), {
        type: 'string',
        description: 'The display name.',
        deprecated: true,
      });
    }),
);

/** The properties documented for `z.infer<typeof userSchema>`, which `declarations` declare. */
async function zodProperties(declarations: string) {
  const document = await documented({
    'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
import z from 'zod';

${declarations}

export const app = new Hono();

declare const body: z.infer<typeof userSchema>;

/** @openapi readUser */
app.get('/user', validate(() => ({})), (c) => c.json(body));
`,
  });
  return document.inline(document.body('GET /user', 200)).properties;
}

test('a property of z.infer carries the JSDoc of its shape property', async () => {
  const properties = await zodProperties(`const userSchema = z.object({
  /** The user's id. */
  id: z.string(),
  /**
   * The display name.
   * @deprecated Use handle.
   */
  name: z.string(),
});`);

  assert.deepStrictEqual(properties, {
    id: { type: 'string', description: "The user's id." },
    name: {
      type: 'string',
      description: 'The display name.',
      deprecated: true,
    },
  });
});

test('a property of z.infer carries its zod description', async () => {
  const properties = await zodProperties(`const userSchema = z.object({
  id: z.string().describe("The user's id."),
  name: z.string().meta({ description: 'The display name.', deprecated: true }),
});`);

  assert.deepStrictEqual(properties, {
    id: { type: 'string', description: "The user's id." },
    name: {
      type: 'string',
      description: 'The display name.',
      deprecated: true,
    },
  });
});

test('a zod description given through a const is carried', async () => {
  const properties = await zodProperties(`const idText = "The user's id.";
const nameMeta = { description: 'The display name.' } as const;
const userSchema = z.object({
  id: z.string().describe(idText),
  name: z.string().meta(nameMeta),
});`);

  assert.deepStrictEqual(properties, {
    id: { type: 'string', description: "The user's id." },
    name: { type: 'string', description: 'The display name.' },
  });
});

test('a zod meta deprecated flag deprecates the property', async () => {
  const properties = await zodProperties(`const userSchema = z.object({
  legacyId: z.string().meta({ deprecated: true }),
});`);

  assert.deepStrictEqual(properties, {
    legacyId: { type: 'string', deprecated: true },
  });
});

test('a later zod describe replaces an earlier one, and wins over the JSDoc', async () => {
  const properties = await zodProperties(`const userSchema = z.object({
  /** The JSDoc text. */
  id: z.string().describe('The first text.').describe('The last text.'),
  name: z.string().describe('The name.').optional(),
});`);

  assert.deepStrictEqual(properties, {
    id: { type: 'string', description: 'The last text.' },
    name: { type: 'string', description: 'The name.' },
  });
});

test('a zod describe whose argument is not one string literal fails analysis naming the site', async () => {
  await assert.rejects(
    zodProperties(`declare const text: string;
const userSchema = z.object({
  id: z.string().describe(text),
});`),
    (error: Error) => {
      assert.match(
        error.message,
        /zod's \.describe\(\) argument at .*route\.ts:7:27 is string, not one string literal, so the document cannot carry it; pass a string literal or an as const value\./,
      );
      return true;
    },
  );
});

test('a method of user code named describe is not read as zod metadata', async () => {
  const properties = await zodProperties(`const schemas = {
  describe: (text: string) => z.string().max(text.length),
};
const userSchema = z.object({
  id: schemas.describe('Not zod metadata.'),
});`);

  assert.deepStrictEqual(properties, { id: { type: 'string' } });
});

test('a zod that the project loads from outside node_modules carries its description', async () => {
  await using workspace = await analysisWorkspace(
    'property-doc-zod-vendored-',
    {
      'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
import z from 'zod';

const userSchema = z.object({
  id: z.string().describe("The user's id."),
});

export const app = new Hono();

declare const body: z.infer<typeof userSchema>;

/** @openapi readUser */
app.get('/user', validate(() => ({})), (c) => c.json(body));
`,
    },
    { paths: { zod: ['./vendor/zod/index.d.cts'] } },
  );
  await cp(
    dirname(fileURLToPath(import.meta.resolve('zod/package.json'))),
    join(workspace.path, 'vendor/zod'),
    {
      recursive: true,
      filter: (source) =>
        source.endsWith('.d.cts') || !/\.(?:c?js|mjs|ts)$/.test(source),
    },
  );
  using project = openAnalysisProject(workspace.tsconfig);
  const spec = await analyze(project, { responseAnalyzer });
  const document = new AnalyzedDocument(spec);

  const body = document.inline(document.body('GET /user', 200));
  assert.deepStrictEqual(body.properties, {
    id: { type: 'string', description: "The user's id." },
  });
});

test('a property merged from two declarations takes the nearest description and any deprecation', async () => {
  const document = await documented({
    'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

interface Named {
  /** The name people see. */
  name: string;
}

interface Labeled {
  /** @deprecated Use title. */
  name: string;
  /** The label's title. */
  title: string;
}

export const app = new Hono();

declare const body: Named & Labeled;

/** @openapi readLabel */
app.get('/label', validate(() => ({})), (c) => c.json(body));
`,
  });

  const body = document.inline(document.body('GET /label', 200));
  assert.deepStrictEqual(body.properties, {
    name: {
      type: 'string',
      description: 'The name people see.',
      deprecated: true,
    },
    title: { type: 'string', description: "The label's title." },
  });
});

test('a field of a returned class instance carries its JSDoc', async () => {
  const document = await documented({
    'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

class Account {
  /** The account's id. */
  id = 'a';
  /** @deprecated Use id. */
  legacyId = 'b';
}

export const app = new Hono();

/** @openapi readAccount */
app.get('/account', validate(() => ({})), (c) => c.json(new Account()));
`,
  });

  assert.deepStrictEqual(document.component('Account').properties, {
    id: { type: 'string', description: "The account's id." },
    legacyId: { type: 'string', deprecated: true },
  });
});
