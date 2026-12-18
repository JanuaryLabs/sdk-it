import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';
import { cp } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { analysisWorkspace } from '@sdk-it/testing';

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

async function responseProperties(prefix: string, returned: string) {
  await using workspace = await analysisWorkspace(prefix, {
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
  using project = openAnalysisProject(workspace.tsconfig);
  const spec = await analyze(project, { responseAnalyzer });
  const schema: any =
    spec.paths['/user']?.get?.responses?.['200']?.content?.['application/json']
      ?.schema;
  const target: any = schema.$ref
    ? spec.components.schemas?.[schema.$ref.split('/').at(-1)]
    : schema;
  return target.properties;
}

test('a property read directly from its interface carries its JSDoc', async () => {
  const properties = await responseProperties('property-doc-direct-', 'User');

  assert.strictEqual(properties.id.description, "The user's id.");
  assert.strictEqual(properties.name.description, 'The display name.');
  assert.strictEqual(properties.name.deprecated, true);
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
      const properties = await responseProperties(
        'property-doc-mapped-',
        mapped,
      );

      assert.strictEqual(properties.id.description, "The user's id.");
      assert.strictEqual(properties.name.description, 'The display name.');
      assert.strictEqual(properties.name.deprecated, true);
    }),
);

test('a property of z.infer carries the JSDoc of its shape property', async () => {
  await using workspace = await analysisWorkspace('property-doc-zod-jsdoc-', {
    'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
import z from 'zod';

const userSchema = z.object({
  /** The user's id. */
  id: z.string(),
  /**
   * The display name.
   * @deprecated Use handle.
   */
  name: z.string(),
});

export const app = new Hono();

declare const body: z.infer<typeof userSchema>;

/** @openapi readUser */
app.get('/user', validate(() => ({})), (c) => c.json(body));
`,
  });
  using project = openAnalysisProject(workspace.tsconfig);
  const spec = await analyze(project, { responseAnalyzer });
  const schema: any =
    spec.paths['/user']?.get?.responses?.['200']?.content?.['application/json']
      ?.schema;

  assert.deepStrictEqual(schema.properties, {
    id: { type: 'string', description: "The user's id." },
    name: {
      type: 'string',
      description: 'The display name.',
      deprecated: true,
    },
  });
});

async function zodProperties(prefix: string, declarations: string) {
  await using workspace = await analysisWorkspace(prefix, {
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
  using project = openAnalysisProject(workspace.tsconfig);
  const spec = await analyze(project, { responseAnalyzer });
  const schema: any =
    spec.paths['/user']?.get?.responses?.['200']?.content?.['application/json']
      ?.schema;
  return schema.properties;
}

test('a property of z.infer carries its zod description', async () => {
  const properties = await zodProperties(
    'property-doc-zod-',
    `const userSchema = z.object({
  id: z.string().describe("The user's id."),
  name: z.string().meta({ description: 'The display name.', deprecated: true }),
});`,
  );

  assert.strictEqual(properties.id.description, "The user's id.");
  assert.strictEqual(properties.name.description, 'The display name.');
  assert.strictEqual(properties.name.deprecated, true);
});

test('a zod description given through a const is carried', async () => {
  const properties = await zodProperties(
    'property-doc-zod-const-',
    `const idText = "The user's id.";
const nameMeta = { description: 'The display name.' } as const;
const userSchema = z.object({
  id: z.string().describe(idText),
  name: z.string().meta(nameMeta),
});`,
  );

  assert.deepStrictEqual(properties, {
    id: { type: 'string', description: "The user's id." },
    name: { type: 'string', description: 'The display name.' },
  });
});

test('a zod meta deprecated flag deprecates the property', async () => {
  const properties = await zodProperties(
    'property-doc-zod-deprecated-',
    `const userSchema = z.object({
  legacyId: z.string().meta({ deprecated: true }),
});`,
  );

  assert.deepStrictEqual(properties, {
    legacyId: { type: 'string', deprecated: true },
  });
});

test('a later zod describe replaces an earlier one, and wins over the JSDoc', async () => {
  const properties = await zodProperties(
    'property-doc-zod-later-',
    `const userSchema = z.object({
  /** The JSDoc text. */
  id: z.string().describe('The first text.').describe('The last text.'),
  name: z.string().describe('The name.').optional(),
});`,
  );

  assert.deepStrictEqual(properties, {
    id: { type: 'string', description: 'The last text.' },
    name: { type: 'string', description: 'The name.' },
  });
});

test('a zod describe whose argument is not one string literal fails analysis naming the site', async () => {
  await assert.rejects(
    zodProperties(
      'property-doc-zod-unknown-',
      `declare const text: string;
const userSchema = z.object({
  id: z.string().describe(text),
});`,
    ),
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
  const properties = await zodProperties(
    'property-doc-zod-local-',
    `const schemas = {
  describe: (text: string) => z.string().max(text.length),
};
const userSchema = z.object({
  id: schemas.describe('Not zod metadata.'),
});`,
  );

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
  const schema: any =
    spec.paths['/user']?.get?.responses?.['200']?.content?.['application/json']
      ?.schema;

  assert.deepStrictEqual(schema.properties, {
    id: { type: 'string', description: "The user's id." },
  });
});

test('a property merged from two declarations takes the nearest description and any deprecation', async () => {
  await using workspace = await analysisWorkspace('property-doc-roots-', {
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
  using project = openAnalysisProject(workspace.tsconfig);
  const spec = await analyze(project, { responseAnalyzer });
  const schema: any =
    spec.paths['/label']?.get?.responses?.['200']?.content?.['application/json']
      ?.schema;

  assert.deepStrictEqual(schema.properties, {
    name: {
      type: 'string',
      description: 'The name people see.',
      deprecated: true,
    },
    title: { type: 'string', description: "The label's title." },
  });
});

test('a field of a returned class instance carries its JSDoc', async () => {
  await using workspace = await analysisWorkspace('property-doc-class-', {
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
  using project = openAnalysisProject(workspace.tsconfig);
  const spec = await analyze(project, { responseAnalyzer });
  const account: any = spec.components.schemas?.['Account'];

  assert.deepStrictEqual(account.properties, {
    id: { type: 'string', description: "The account's id." },
    legacyId: { type: 'string', deprecated: true },
  });
});
