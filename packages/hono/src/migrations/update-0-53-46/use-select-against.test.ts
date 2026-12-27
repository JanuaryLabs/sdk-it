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
    'use-select-against': z.object({
      version: z.string(),
      implementation: z.string(),
    }),
  }),
});

const migrationModule = z.object({
  default: z.custom<Migration>((value) => typeof value === 'function'),
});

/** The migration as `nx migrate` finds it: the package's nx-migrations, then its migrations.json entry. */
async function useSelectAgainst(): Promise<Migration> {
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
  const entry = generators['use-select-against'];
  assert.equal(entry.version, '0.53.46');
  const module: unknown = await import(
    pathToFileURL(join(root, entry.implementation)).href
  );
  return migrationModule.parse(module).default;
}

function workspace(
  files: Record<string, string>,
  formatter: 'none' | 'prettier' = 'none',
): Tree {
  const tree = createTreeWithEmptyWorkspace({ formatter });
  for (const [path, content] of Object.entries(files)) {
    tree.write(path, content);
  }
  return tree;
}

const rule =
  "Rewrite each payload call of validate() by hand: payload.<source>('<name>', schema) is { select: payload.<source>.<name>, against: schema }, or { select: payload.<source>['<name>'], against: schema } when the name is no identifier, and payload.body(schema) is { select: payload.body, against: schema }, for the sources params, query, queries, headers and body.";

test('a call of each source becomes a select by property, and the parameter keeps its name', async () => {
  const migrate = await useSelectAgainst();
  const path = 'apps/api/src/books.route.ts';
  const tree = workspace({
    [path]: `import { validate } from '@sdk-it/hono/runtime';
import { z } from 'zod';

app.post(
  '/users/:userId/books',
  validate('application/json', (input) => ({
    userId: input.params('userId', z.uuid()),
    page: input.query('page', z.coerce.number().int()),
    categories: input.queries('category', z.array(z.string())),
    token: input.headers('authorization', z.string()),
    title: input.body('title', z.string().min(1)),
    kind: input.body('class', z.string()),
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
    userId: { select: input.params.userId, against: z.uuid() },
    page: { select: input.query.page, against: z.coerce.number().int() },
    categories: { select: input.queries.category, against: z.array(z.string()) },
    token: { select: input.headers.authorization, against: z.string() },
    title: { select: input.body.title, against: z.string().min(1) },
    kind: { select: input.body.class, against: z.string() },
  })),
  (c) => c.json(c.var.input),
);
`,
  );
  assert.deepEqual(result, { skipAgentic: true });
});

test('a name that is no identifier keeps its expression in an element access: a string, a const, a template and a template with substitutions', async () => {
  const migrate = await useSelectAgainst();
  const path = 'apps/api/src/upload.route.ts';
  const tree = workspace({
    [path]: `import { validate } from '@sdk-it/hono/runtime';

const prefix = 'x-' as const;
app.post(
  '/upload',
  validate('multipart/form-data', (payload) => ({
    apiKey: payload.headers('x-api-key', z.string()),
    files: payload.body("files[]", z.array(z.file())),
    name: payload.body(NAME, z.string()),
    page: payload.query(\`page\`, z.string()),
    trace: payload.headers(\`\${prefix}trace\`, z.string()),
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
    apiKey: { select: payload.headers['x-api-key'], against: z.string() },
    files: { select: payload.body["files[]"], against: z.array(z.file()) },
    name: { select: payload.body[NAME], against: z.string() },
    page: { select: payload.query[\`page\`], against: z.string() },
    trace: { select: payload.headers[\`\${prefix}trace\`], against: z.string() },
  })),
);
`,
  );
});

test('payload.body(schema) becomes a select of the whole body', async () => {
  const migrate = await useSelectAgainst();
  const path = 'apps/api/src/batch.route.ts';
  const tree = workspace({
    [path]: `import { validate } from '@sdk-it/hono/runtime';

app.post(
  '/batch',
  validate((payload) => ({
    items: payload.body(z.array(z.string())),
  })),
);
app.post(
  '/one',
  validate((payload) => ({
    item: payload.body(Schema),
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
    items: { select: payload.body, against: z.array(z.string()) },
  })),
);
app.post(
  '/one',
  validate((payload) => ({
    item: { select: payload.body, against: Schema },
  })),
);
`,
  );
});

test('a multi-line schema keeps its text, its layout and its comments', async () => {
  const migrate = await useSelectAgainst();
  const path = 'apps/api/src/logs.route.ts';
  const tree = workspace({
    [path]: `import { validate } from '@sdk-it/hono/runtime';

app.post(
  '/logs',
  validate((payload) => ({
    batch: payload.body(
      z
        .array(
          z.object({
            // Required: an error with no message is not an error.
            message: z.string().max(4_000),
            /* the route's bodyLimit bounds its size */
            data: z.unknown().optional(),
          }),
        )
        .min(1),
    ),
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
    batch: { select: payload.body, against: z
        .array(
          z.object({
            // Required: an error with no message is not an error.
            message: z.string().max(4_000),
            /* the route's bodyLimit bounds its size */
            data: z.unknown().optional(),
          }),
        )
        .min(1) },
  })),
);
`,
  );
});

test('a comment of the field stays, and a comment of the call outside its arguments moves above the field', async () => {
  const migrate = await useSelectAgainst();
  const path = 'apps/api/src/search.route.ts';
  const tree = workspace({
    [path]: `import { validate } from '@sdk-it/hono/runtime';

app.get(
  '/search',
  validate((payload) => ({
    // the search box
    q: payload.query(
      // what the user typed
      'q',
      /* trimmed */ z.string().trim(), // never empty
    ), // required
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
    // the search box
    // what the user typed
    /* trimmed */
    // never empty
    q: { select: payload.query.q, against: z.string().trim() }, // required
  })),
);
`,
  );
});

test('a destructured parameter keeps its local names', async () => {
  const migrate = await useSelectAgainst();
  const path = 'apps/api/src/users.route.ts';
  const tree = workspace({
    [path]: `import { validate } from '@sdk-it/hono/runtime';

app.post(
  '/users/:id',
  validate(({ params, body: fields }) => ({
    id: params('id', z.uuid()),
    name: fields('name', z.string()),
    everything: fields(z.object({})),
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
    id: { select: params.id, against: z.uuid() },
    name: { select: fields.name, against: z.string() },
    everything: { select: fields, against: z.object({}) },
  })),
);
`,
  );
});

test('openapi, a renamed import, a namespace import and a function selector that returns its fields are each rewritten', async () => {
  const migrate = await useSelectAgainst();
  const tree = workspace({
    'apps/api/src/a.ts': `import { openapi } from '@sdk-it/hono/runtime';
app.get('/a', openapi((p) => ({ id: p.params('id', z.string()) })));
`,
    'apps/api/src/b.mts': `import { validate as check } from '@sdk-it/hono';
app.get('/b', check(function (p) {
  if (strict) return { id: p.query('id', z.uuid()) };
  return { id: p.query('id', z.string()) };
}));
`,
    'apps/api/src/c.cts': `import * as hono from '@sdk-it/hono/runtime';
app.get('/c', hono.validate((p) => ({ id: p.headers('id', z.string()) })));
`,
    'apps/web/src/d.tsx': `import { validate } from '@sdk-it/hono/runtime';
export const d = <Route handler={validate((p) => ({ id: p.body('id', z.string()) }))} />;
`,
  });

  const result = await migrate(tree);

  assert.equal(
    tree.read('apps/api/src/a.ts', 'utf8'),
    `import { openapi } from '@sdk-it/hono/runtime';
app.get('/a', openapi((p) => ({ id: { select: p.params.id, against: z.string() } })));
`,
  );
  assert.equal(
    tree.read('apps/api/src/b.mts', 'utf8'),
    `import { validate as check } from '@sdk-it/hono';
app.get('/b', check(function (p) {
  if (strict) return { id: { select: p.query.id, against: z.uuid() } };
  return { id: { select: p.query.id, against: z.string() } };
}));
`,
  );
  assert.equal(
    tree.read('apps/api/src/c.cts', 'utf8'),
    `import * as hono from '@sdk-it/hono/runtime';
app.get('/c', hono.validate((p) => ({ id: { select: p.headers.id, against: z.string() } })));
`,
  );
  assert.equal(
    tree.read('apps/web/src/d.tsx', 'utf8'),
    `import { validate } from '@sdk-it/hono/runtime';
export const d = <Route handler={validate((p) => ({ id: { select: p.body.id, against: z.string() } }))} />;
`,
  );
  assert.deepEqual(result, { skipAgentic: true });
});

test('a second run changes nothing', async () => {
  const migrate = await useSelectAgainst();
  const path = 'apps/api/src/books.route.ts';
  const first = workspace({
    [path]: `import { validate } from '@sdk-it/hono/runtime';

app.post(
  '/books',
  validate((payload) => ({
    title: payload.body('title', z.string()),
    all: payload.body(z.object({})),
    token: payload.headers('x-token', z.string()),
  })),
);
`,
  });
  await migrate(first);
  const migrated = first.read(path, 'utf8');
  if (!migrated?.includes('title: { select: payload.body.title, ')) {
    throw new Error(`the first run does not rewrite the title in ${path}`);
  }
  const second = workspace({ [path]: migrated });
  const before = second.listChanges().length;

  const result = await migrate(second);

  assert.equal(second.read(path, 'utf8'), migrated);
  assert.equal(second.listChanges().length, before);
  assert.deepEqual(result, { skipAgentic: true });
});

test('a shape the migration cannot rewrite stays and is a next step by file and line', async () => {
  const migrate = await useSelectAgainst();
  const path = 'apps/api/src/left.route.ts';
  const source = `import { validate } from '@sdk-it/hono/runtime';

app.get('/a', validate(selector));
app.get(
  '/b',
  validate((payload) => ({
    ...paging(payload),
    filters: payload.query(z.object({})),
    none: payload.body(),
    three: payload.body('three', z.string(), true),
    rest: payload.body(...args),
    typed: payload.body<string>('typed', z.string()),
    optional: payload.query('optional', z.string()).optional(),
    maybe: payload.body?.('maybe', z.string()),
    shared,
    page: payload.query('page', z.string()),
  })),
);
app.get(
  '/c',
  validate((payload) => {
    const id = payload.params('id', z.string());
    return { id: id };
  }),
);
app.get('/d', validate((payload) => fieldsOf(payload)));
app.get('/e', validate(({ params, ...others }) => ({ id: params('id', z.string()) })));
app.get('/f', validate(() => ({ id: shared.id })));
app.get('/g', validate(([first]) => ({ id: first('id', z.string()) })));
`;
  const tree = workspace({ [path]: source });

  const result = await migrate(tree);

  assert.equal(
    tree.read(path, 'utf8'),
    source.replace(
      "page: payload.query('page', z.string())",
      'page: { select: payload.query.page, against: z.string() }',
    ),
  );
  const at = `use-select-against: ${path}`;
  const steps = [
    rule,
    `${at}:3: the selector is not an inline function, so its fields are not read`,
    `${at}:7: the selector spreads a value into its fields, so the fields of that value are not read`,
    `${at}:8: the query call has one argument, and only body is read whole`,
    `${at}:9: the body call's arguments are neither a name and a schema nor one schema`,
    `${at}:10: the body call's arguments are neither a name and a schema nor one schema`,
    `${at}:11: the body call's arguments are neither a name and a schema nor one schema`,
    `${at}:12: the body call has type arguments, and a { select, against } field takes none`,
    `${at}:13: the field's value is not a direct call of a source of the selector's parameter`,
    `${at}:14: the field's value is not a direct call of a source of the selector's parameter`,
    `${at}:15: the field has no value of its own here, so its payload call is not read`,
    `${at}:22: the payload call is not the value of a field of the object that the selector returns`,
    `${at}:23: the field's value is not a direct call of a source of the selector's parameter`,
    `${at}:26: the selector returns a value that is not an object literal, so its fields are not read`,
    `${at}:27: the selector's parameter destructures ...others, which is not one of payload's sources`,
    `${at}:28: the selector has no parameter, so its field calls no payload source`,
    `${at}:29: the selector's parameter is neither a name nor a destructuring of payload's sources`,
  ];
  assert.deepEqual(result, { nextSteps: steps, agentContext: steps });
});

test('a file that does not import validate from @sdk-it/hono stays, even with the same shape', async () => {
  const migrate = await useSelectAgainst();
  const local = `import { validate } from './validate.ts';
// @sdk-it/hono is not where this validate comes from
app.get('/a', validate((payload) => ({ id: payload.params('id', z.string()) })));
`;
  const other = `import { validate } from '@sdk-it/hono-extras';
app.get('/b', validate((payload) => ({ id: payload.params('id', z.string()) })));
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

test('a rewritten field that is longer than one line is laid out by the prettier of the workspace', async () => {
  const migrate = await useSelectAgainst();
  const path = 'apps/api/src/books.route.ts';
  const tree = workspace(
    {
      [path]: `import { validate } from '@sdk-it/hono/runtime';

app.post(
  '/books',
  validate((payload) => ({
    page: payload.query('page', z.coerce.number().int().min(1).default(1)),
  })),
  (c) => c.json(c.var.input),
);
`,
    },
    'prettier',
  );

  const result = await migrate(tree);

  assert.equal(
    tree.read(path, 'utf8'),
    `import { validate } from '@sdk-it/hono/runtime';

app.post(
  '/books',
  validate((payload) => ({
    page: {
      select: payload.query.page,
      against: z.coerce.number().int().min(1).default(1),
    },
  })),
  (c) => c.json(c.var.input),
);
`,
  );
  assert.deepEqual(result, { skipAgentic: true });
});

test('a return of a function nested in the selector is not a return of the selector, so its payload call stays and is a next step', async () => {
  const migrate = await useSelectAgainst();
  const path = 'apps/api/src/nested.route.ts';
  const tree = workspace({
    [path]: `import { validate } from '@sdk-it/hono/runtime';

app.get(
  '/books/:id',
  validate((payload) => {
    const paging = () => {
      return { page: payload.query('page', z.string()) };
    };
    return { id: payload.params('id', z.uuid()) };
  }),
);
`,
  });

  const result = await migrate(tree);

  assert.equal(
    tree.read(path, 'utf8'),
    `import { validate } from '@sdk-it/hono/runtime';

app.get(
  '/books/:id',
  validate((payload) => {
    const paging = () => {
      return { page: payload.query('page', z.string()) };
    };
    return { id: { select: payload.params.id, against: z.uuid() } };
  }),
);
`,
  );
  const steps = [
    rule,
    `use-select-against: ${path}:7: the payload call is not the value of a field of the object that the selector returns`,
  ];
  assert.deepEqual(result, { nextSteps: steps, agentContext: steps });
});

test("a call of a nested function's own parameter of the same name stays and is no next step", async () => {
  const migrate = await useSelectAgainst();
  const path = 'apps/api/src/shadowed.route.ts';
  const tree = workspace({
    [path]: `import { validate } from '@sdk-it/hono/runtime';
import { z } from 'zod';

app.post('/a', validate((payload) => ({
  a: payload.body('a', z.string().transform((payload) => payload.body('x', 1))),
  b: payload.body('b', z.string().transform(function ([{ inner: payload }]) { return payload.body('x', 1); })),
})));
app.post('/b', validate(({ body }) => ({
  a: body('a', z.string().transform((body) => body('x', 1))),
  b: body('b', z.string().transform(({ body }) => body('x', 1))),
})));
`,
  });

  const result = await migrate(tree);

  assert.equal(
    tree.read(path, 'utf8'),
    `import { validate } from '@sdk-it/hono/runtime';
import { z } from 'zod';

app.post('/a', validate((payload) => ({
  a: { select: payload.body.a, against: z.string().transform((payload) => payload.body('x', 1)) },
  b: { select: payload.body.b, against: z.string().transform(function ([{ inner: payload }]) { return payload.body('x', 1); }) },
})));
app.post('/b', validate(({ body }) => ({
  a: { select: body.a, against: z.string().transform((body) => body('x', 1)) },
  b: { select: body.b, against: z.string().transform(({ body }) => body('x', 1)) },
})));
`,
  );
  assert.deepEqual(result, { skipAgentic: true });
});

test('a nested function that binds one destructured source again still reports a call of another', async () => {
  const migrate = await useSelectAgainst();
  const path = 'apps/api/src/partly-shadowed.route.ts';
  const tree = workspace({
    [path]: `import { validate } from '@sdk-it/hono/runtime';

app.post('/a', validate(({ body, query }) => ({
  a: body('a', z.string().transform((body) => {
    body('x', 1);
    return query('y', z.string());
  })),
})));
`,
  });

  const result = await migrate(tree);

  const steps = [
    rule,
    `use-select-against: ${path}:6: the payload call is not the value of a field of the object that the selector returns`,
  ];
  assert.deepEqual(result, { nextSteps: steps, agentContext: steps });
});

test('a validate call with a content type and no selector stays and is no next step', async () => {
  const migrate = await useSelectAgainst();
  const path = 'apps/api/src/draft.route.ts';
  const source = `import { validate } from '@sdk-it/hono/runtime';

app.post('/books', validate('application/json'));
`;
  const tree = workspace({ [path]: source });

  const result = await migrate(tree);

  assert.equal(tree.read(path, 'utf8'), source);
  assert.deepEqual(result, { skipAgentic: true });
});
