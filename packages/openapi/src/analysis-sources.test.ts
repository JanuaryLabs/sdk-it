import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { AnalysisSources, generateDocument } from '@sdk-it/openapi';
import { analysisWorkspace } from '@sdk-it/testing';

function route(path: string) {
  return `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/** @openapi listBooks */
app.get('${path}', validate(() => ({})), (c) => c.json([{ id: 'b1' }]));
`;
}

const base = {
  openapi: '3.1.0',
  info: { title: 'Library', version: '1' },
} as const;

test('a backend derived again through kept analysis sources reads a route file edited since the last derivation', async () => {
  await using workspace = await analysisWorkspace('openapi-sources-edit-', {
    'src/app.ts': route('/books'),
  });
  using sources = new AnalysisSources();
  const definition = {
    tsconfig: pathToFileURL(workspace.tsconfig),
    document: base,
  };
  const before = await generateDocument(definition, sources);

  await writeFile(join(workspace.path, 'src/app.ts'), route('/shelves'));
  const after = await generateDocument(definition, sources);

  assert.deepStrictEqual(Object.keys(before.document.paths ?? {}), ['/books']);
  assert.deepStrictEqual(Object.keys(after.document.paths ?? {}), ['/shelves']);
});

test('a backend derived again through kept analysis sources reads a response type edited in a file the unchanged route imports', async () => {
  await using workspace = await analysisWorkspace('openapi-sources-type-', {
    'src/book.ts': 'export interface Book {\n  id: string;\n}\n',
    'src/app.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
import type { Book } from './book.ts';

export const app = new Hono();
declare const books: Book[];

/** @openapi listBooks */
app.get('/books', validate(() => ({})), (c) => c.json(books));
`,
  });
  using sources = new AnalysisSources();
  const definition = {
    tsconfig: pathToFileURL(workspace.tsconfig),
    document: base,
  };
  const before = await generateDocument(definition, sources);

  await writeFile(
    join(workspace.path, 'src/book.ts'),
    'export interface Book {\n  id: string;\n  title: string;\n}\n',
  );
  const after = await generateDocument(definition, sources);

  assert.deepStrictEqual(before.document.components?.schemas?.['Book'], {
    type: 'object',
    properties: { id: { type: 'string' } },
    required: ['id'],
    additionalProperties: false,
  });
  assert.deepStrictEqual(after.document.components?.schemas?.['Book'], {
    type: 'object',
    properties: { id: { type: 'string' }, title: { type: 'string' } },
    required: ['id', 'title'],
    additionalProperties: false,
  });
});

test("a backend derived again through kept analysis sources reads an edit to a dependency's declarations under node_modules", async () => {
  await using workspace = await analysisWorkspace('openapi-sources-dts-', {
    'src/app.ts': `import { Hono } from 'hono';
import type { Book } from 'shelf';
import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();
declare const books: Book[];

/** @openapi listBooks */
app.get('/books', validate(() => ({})), (c) => c.json(books));
`,
  });
  // The package as npm installs it: outside the tsconfig's include, found by
  // module resolution only.
  const shelf = join(workspace.path, 'node_modules/shelf');
  await mkdir(shelf, { recursive: true });
  await writeFile(
    join(shelf, 'package.json'),
    JSON.stringify({ name: 'shelf', type: 'module', types: './index.d.ts' }),
  );
  await writeFile(
    join(shelf, 'index.d.ts'),
    'export interface Book {\n  id: string;\n}\n',
  );
  using sources = new AnalysisSources();
  const definition = {
    tsconfig: pathToFileURL(workspace.tsconfig),
    document: base,
  };
  const before = await generateDocument(definition, sources);

  await writeFile(
    join(shelf, 'index.d.ts'),
    'export interface Book {\n  id: string;\n  title: string;\n}\n',
  );
  const after = await generateDocument(definition, sources);

  assert.deepStrictEqual(before.document.components?.schemas?.['Book'], {
    type: 'object',
    properties: { id: { type: 'string' } },
    required: ['id'],
    additionalProperties: false,
  });
  assert.deepStrictEqual(after.document.components?.schemas?.['Book'], {
    type: 'object',
    properties: { id: { type: 'string' }, title: { type: 'string' } },
    required: ['id', 'title'],
    additionalProperties: false,
  });
});

test("a backend derived again through kept analysis sources reads a route file that the tsconfig's include gained since the last derivation", async () => {
  await using workspace = await analysisWorkspace('openapi-sources-added-', {
    'src/app.ts': route('/books'),
  });
  await writeFile(
    workspace.tsconfig,
    JSON.stringify({
      compilerOptions: {
        module: 'ESNext',
        moduleResolution: 'bundler',
        noEmit: true,
        skipLibCheck: true,
      },
      include: ['src/**/*.ts'],
    }),
  );
  using sources = new AnalysisSources();
  const definition = {
    tsconfig: pathToFileURL(workspace.tsconfig),
    document: base,
  };
  await generateDocument(definition, sources);

  await writeFile(
    join(workspace.path, 'src/authors.ts'),
    `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';

export const authors = new Hono();

/** @openapi listAuthors */
authors.get('/authors', validate(() => ({})), (c) => c.json([{ id: 'a1' }]));
`,
  );
  const after = await generateDocument(definition, sources);

  assert.deepStrictEqual(Object.keys(after.document.paths ?? {}).sort(), [
    '/authors',
    '/books',
  ]);
});

test('two derivations of one backend through the same analysis sources at once both finish', async () => {
  await using workspace = await analysisWorkspace('openapi-sources-overlap-', {
    'src/app.ts': route('/books'),
  });
  using sources = new AnalysisSources();
  const definition = {
    tsconfig: pathToFileURL(workspace.tsconfig),
    document: base,
  };

  const [first, second] = await Promise.all([
    generateDocument(definition, sources),
    generateDocument(definition, sources),
  ]);

  assert.deepStrictEqual(first.document, second.document);
  assert.deepStrictEqual(Object.keys(first.document.paths ?? {}), ['/books']);
});
