import type { Migration, Tree } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import z from 'zod';

const packageManifest = z.object({
  'nx-migrations': z.object({ migrations: z.string() }),
});

const migrationsFile = z.object({
  generators: z.object({
    'use-field-builder': z.object({
      version: z.string(),
      implementation: z.string(),
    }),
  }),
});

const migrationModule = z.object({
  default: z.custom<Migration>((value) => typeof value === 'function'),
});

/** The migration as `nx migrate` finds it: the package's nx-migrations, then its migrations.json entry. */
async function useFieldBuilder(): Promise<Migration> {
  const manifestPath = findPackageJSON('@sdk-it/hono', import.meta.url);
  if (manifestPath === undefined) {
    throw new Error('@sdk-it/hono does not resolve from this test');
  }
  const root = dirname(manifestPath);
  const manifest = packageManifest.parse(
    JSON.parse(readFileSync(manifestPath, 'utf8')),
  );
  const { generators } = migrationsFile.parse(
    JSON.parse(
      readFileSync(join(root, manifest['nx-migrations'].migrations), 'utf8'),
    ),
  );
  const entry = generators['use-field-builder'];
  assert.equal(entry.version, '0.53.15');
  const module = migrationModule.parse(
    await import(pathToFileURL(join(root, entry.implementation)).href),
  );
  return module.default;
}

function workspace(files: Record<string, string>): Tree {
  const tree = createTreeWithEmptyWorkspace({ formatter: 'none' });
  for (const [path, content] of Object.entries(files)) {
    tree.write(path, content);
  }
  return tree;
}

const rule =
  "Rewrite each { select, against } field of validate() by hand: { select: payload.<source>.<name>, against: schema } and { select: payload.<source>['<name>'], against: schema } are payload.<source>('<name>', schema), and { select: payload.body, against: schema } is payload.body(schema), for the sources params, query, queries, headers and body; a refinement or chained call goes inside the schema argument.";

test('a field named by a property of each source becomes the source call, and the parameter keeps its name', async () => {
  const migrate = await useFieldBuilder();
  const path = 'apps/api/src/books.route.ts';
  const tree = workspace({
    [path]: `import { validate } from '@sdk-it/hono/runtime';
import { z } from 'zod';

app.post(
  '/users/:userId/books',
  validate('application/json', (input) => ({
    userId: {
      select: input.params.userId,
      against: z.uuid(),
    },
    page: { select: input.query.page, against: z.coerce.number().int() },
    categories: { select: input.queries.category, against: z.array(z.string()) },
    token: { select: input.headers.authorization, against: z.string() },
    title: { select: input.body.title, against: z.string().min(1) },
  })),
  (c) => c.json(c.var.input),
);
`,
  });

  const result = await migrate(tree);

  assert.equal(
    tree.read(path, 'utf8'),
    `import { validate } from '@sdk-it/hono/runtime';
import { z } from 'zod';

app.post(
  '/users/:userId/books',
  validate('application/json', (input) => ({
    userId: input.params('userId', z.uuid()),
    page: input.query('page', z.coerce.number().int()),
    categories: input.queries('category', z.array(z.string())),
    token: input.headers('authorization', z.string()),
    title: input.body('title', z.string().min(1)),
  })),
  (c) => c.json(c.var.input),
);
`,
  );
  assert.deepEqual(result, { skipAgentic: true });
});

test('a field named by an element access keeps its name expression: a string, a template and a template with substitutions', async () => {
  const migrate = await useFieldBuilder();
  const path = 'apps/api/src/upload.route.ts';
  const tree = workspace({
    [path]: `import { validate } from '@sdk-it/hono/runtime';

const prefix = 'x-' as const;
app.post(
  '/upload',
  validate('multipart/form-data', (payload) => ({
    apiKey: { select: payload.headers['x-api-key'], against: z.string() },
    files: { select: payload.body["files[]"], against: z.array(z.file()) },
    page: { select: payload.query[\`page\`], against: z.string() },
    trace: { select: payload.headers[\`\${prefix}trace\`], against: z.string() },
  })),
);
`,
  });

  await migrate(tree);

  assert.equal(
    tree.read(path, 'utf8'),
    `import { validate } from '@sdk-it/hono/runtime';

const prefix = 'x-' as const;
app.post(
  '/upload',
  validate('multipart/form-data', (payload) => ({
    apiKey: payload.headers('x-api-key', z.string()),
    files: payload.body("files[]", z.array(z.file())),
    page: payload.query(\`page\`, z.string()),
    trace: payload.headers(\`\${prefix}trace\`, z.string()),
  })),
);
`,
  );
});

test('the whole body becomes payload.body(schema), also when against comes before select', async () => {
  const migrate = await useFieldBuilder();
  const path = 'apps/api/src/batch.route.ts';
  const tree = workspace({
    [path]: `import { validate } from '@sdk-it/hono/runtime';

app.post(
  '/batch',
  validate((payload) => ({
    items: { against: z.array(z.string()), select: payload.body },
  })),
);
app.post(
  '/one',
  validate((payload) => ({
    item: { select: payload.body, against: z.string() },
  })),
);
`,
  });

  await migrate(tree);

  assert.equal(
    tree.read(path, 'utf8'),
    `import { validate } from '@sdk-it/hono/runtime';

app.post(
  '/batch',
  validate((payload) => ({
    items: payload.body(z.array(z.string())),
  })),
);
app.post(
  '/one',
  validate((payload) => ({
    item: payload.body(z.string()),
  })),
);
`,
  );
});

test('a multi-line schema keeps its text, its layout and its comments', async () => {
  const migrate = await useFieldBuilder();
  const path = 'apps/api/src/logs.route.ts';
  const tree = workspace({
    [path]: `import { validate } from '@sdk-it/hono/runtime';

app.post(
  '/logs',
  validate((payload) => ({
    batch: {
      select: payload.body,
      against: z
        .array(
          z.object({
            // Required: an error with no message is not an error.
            message: z.string().max(4_000),
            /* the route's bodyLimit bounds its size */
            data: z.unknown().optional(),
          }),
        )
        .min(1),
    },
  })),
);
`,
  });

  await migrate(tree);

  assert.equal(
    tree.read(path, 'utf8'),
    `import { validate } from '@sdk-it/hono/runtime';

app.post(
  '/logs',
  validate((payload) => ({
    batch: payload.body(z
        .array(
          z.object({
            // Required: an error with no message is not an error.
            message: z.string().max(4_000),
            /* the route's bodyLimit bounds its size */
            data: z.unknown().optional(),
          }),
        )
        .min(1)),
  })),
);
`,
  );
});

test('a comment of the field object outside its two values moves above the field', async () => {
  const migrate = await useFieldBuilder();
  const path = 'apps/api/src/search.route.ts';
  const tree = workspace({
    [path]: `import { validate } from '@sdk-it/hono/runtime';

app.get(
  '/search',
  validate((payload) => ({
    q: {
      // what the user typed
      select: payload.query.q,
      against: /* trimmed */ z.string().trim(),
    },
  })),
);
`,
  });

  await migrate(tree);

  assert.equal(
    tree.read(path, 'utf8'),
    `import { validate } from '@sdk-it/hono/runtime';

app.get(
  '/search',
  validate((payload) => ({
    // what the user typed
    /* trimmed */
    q: payload.query('q', z.string().trim()),
  })),
);
`,
  );
});

test('a destructured parameter keeps its local names', async () => {
  const migrate = await useFieldBuilder();
  const path = 'apps/api/src/users.route.ts';
  const tree = workspace({
    [path]: `import { validate } from '@sdk-it/hono/runtime';

app.post(
  '/users/:id',
  validate(({ params, body: fields }) => ({
    id: { select: params.id, against: z.uuid() },
    name: { select: fields.name, against: z.string() },
    everything: { select: fields, against: z.object({}) },
  })),
);
`,
  });

  await migrate(tree);

  assert.equal(
    tree.read(path, 'utf8'),
    `import { validate } from '@sdk-it/hono/runtime';

app.post(
  '/users/:id',
  validate(({ params, body: fields }) => ({
    id: params('id', z.uuid()),
    name: fields('name', z.string()),
    everything: fields(z.object({})),
  })),
);
`,
  );
});

test('openapi, a renamed import, a namespace import and a function selector that returns its fields are each rewritten', async () => {
  const migrate = await useFieldBuilder();
  const tree = workspace({
    'apps/api/src/a.ts': `import { openapi } from '@sdk-it/hono/runtime';
app.get('/a', openapi((p) => ({ id: { select: p.params.id, against: z.string() } })));
`,
    'apps/api/src/b.mts': `import { validate as check } from '@sdk-it/hono';
app.get('/b', check(function (p) {
  return { id: { select: p.query.id, against: z.string() } };
}));
`,
    'apps/api/src/c.cts': `import * as hono from '@sdk-it/hono/runtime';
app.get('/c', hono.validate((p) => ({ id: { select: p.headers.id, against: z.string() } })));
`,
    'apps/web/src/d.tsx': `import { validate } from '@sdk-it/hono/runtime';
export const d = <Route handler={validate((p) => ({ id: { select: p.body.id, against: z.string() } }))} />;
`,
  });

  const result = await migrate(tree);

  assert.equal(
    tree.read('apps/api/src/a.ts', 'utf8'),
    `import { openapi } from '@sdk-it/hono/runtime';
app.get('/a', openapi((p) => ({ id: p.params('id', z.string()) })));
`,
  );
  assert.equal(
    tree.read('apps/api/src/b.mts', 'utf8'),
    `import { validate as check } from '@sdk-it/hono';
app.get('/b', check(function (p) {
  return { id: p.query('id', z.string()) };
}));
`,
  );
  assert.equal(
    tree.read('apps/api/src/c.cts', 'utf8'),
    `import * as hono from '@sdk-it/hono/runtime';
app.get('/c', hono.validate((p) => ({ id: p.headers('id', z.string()) })));
`,
  );
  assert.equal(
    tree.read('apps/web/src/d.tsx', 'utf8'),
    `import { validate } from '@sdk-it/hono/runtime';
export const d = <Route handler={validate((p) => ({ id: p.body('id', z.string()) }))} />;
`,
  );
  assert.deepEqual(result, { skipAgentic: true });
});

test('a second run changes nothing', async () => {
  const migrate = await useFieldBuilder();
  const path = 'apps/api/src/books.route.ts';
  const first = workspace({
    [path]: `import { validate } from '@sdk-it/hono/runtime';

app.post(
  '/books',
  validate((payload) => ({
    title: { select: payload.body.title, against: z.string() },
    all: { select: payload.body, against: z.object({}) },
    page: { select: payload.query['page'], against: z.string() },
  })),
);
`,
  });
  await migrate(first);
  const migrated = first.read(path, 'utf8');
  if (migrated === null || migrated === '') {
    throw new Error(`the first run leaves no text in ${path}`);
  }
  const second = workspace({ [path]: migrated });
  const before = second.listChanges().length;

  const result = await migrate(second);

  assert.equal(second.read(path, 'utf8'), migrated);
  assert.equal(second.listChanges().length, before);
  assert.deepEqual(result, { skipAgentic: true });
});

test('a shape the migration cannot rewrite stays and is a next step by file and line', async () => {
  const migrate = await useFieldBuilder();
  const path = 'apps/api/src/left.route.ts';
  const source = `import { validate } from '@sdk-it/hono/runtime';

const selector = (payload) => ({
  id: { select: payload.params.id, against: z.string() },
});
app.get('/a', validate(selector));
app.get(
  '/b',
  validate((payload) => ({
    filters: { select: payload.query, against: z.object({}) },
    id: { select: payload.params.id, against: z.string(), optional: true },
    name: { select: payload.body?.name, against: z.string() },
    page: { select: payload.query.page, against: z.string() },
  })),
);
`;
  const tree = workspace({ [path]: source });

  const result = await migrate(tree);

  assert.equal(
    tree.read(path, 'utf8'),
    source.replace(
      'page: { select: payload.query.page, against: z.string() }',
      "page: payload.query('page', z.string())",
    ),
  );
  const steps = [
    rule,
    `use-field-builder: ${path}:4: it is not a field of the object that an inline validate() selector returns`,
    `use-field-builder: ${path}:10: select reads all of payload.query, and the field builder reads one value of query by its name`,
    `use-field-builder: ${path}:11: the field object holds more than \`select: …\` and \`against: …\`, so it has no one call to become`,
    `use-field-builder: ${path}:12: select is payload.body?.name, which is none of <source>.<name>, <source>['<name>'] or the whole body of the selector's parameter`,
  ];
  assert.deepEqual(result, { nextSteps: steps, agentContext: steps });
});

test('a file that does not import validate from @sdk-it/hono stays, even with the same shape', async () => {
  const migrate = await useFieldBuilder();
  const local = `import { validate } from './validate.ts';
// @sdk-it/hono is not where this validate comes from
app.get('/a', validate((payload) => ({ id: { select: payload.params.id, against: z.string() } })));
`;
  const other = `import { validate } from '@sdk-it/hono-extras';
app.get('/b', validate((payload) => ({ id: { select: payload.params.id, against: z.string() } })));
`;
  const tree = workspace({
    'apps/api/src/local.ts': local,
    'apps/api/src/other.ts': other,
  });
  const before = tree.listChanges().length;

  const result = await migrate(tree);

  assert.equal(tree.read('apps/api/src/local.ts', 'utf8'), local);
  assert.equal(tree.read('apps/api/src/other.ts', 'utf8'), other);
  assert.equal(tree.listChanges().length, before);
  assert.deepEqual(result, { skipAgentic: true });
});
