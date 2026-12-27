# @sdk-it/hono

Hono runtime middleware and response analysis for SDK-IT.

`@sdk-it/hono/runtime` is the canonical home for the shared Hono request
validator. Import it instead of copying its implementation into an application.
See the [validator comparison and contract](../../docs/architecture/hono-validator.md)
for the consolidation decisions and consumer migration notes.

See [`@sdk-it/typescript`](../typescript/README.md) for OpenAPI-to-TypeScript
client generation.

## Installation

```bash
npm install @sdk-it/hono hono zod
npm install --save-dev @sdk-it/core @sdk-it/generic @sdk-it/typescript
```

## Runtime primitives

The runtime exports work without generating an SDK.

### Validate requests

Every route included in OpenAPI generation must use `validate`. The selector
returns one field per input, `{ select, against }`: `select` names the request
value and `against` is the Zod schema that parses it. `payload.<source>.<name>`
selects the value `name` of `params`, `query`, `queries`, `headers` or `body`
(`payload.<source>['<name>']` for a name that is no identifier), and
`payload.body` selects the whole body. `c.var.input` is typed by the schemas
alone, as Zod's parsed output of the object of fields. A `select` that is no
value of `payload` (a text, `undefined`, an object written by hand, or a whole
source other than the body) is a type error. A select that can be `undefined`, such as a conditional one, is a type error too for a caller that compiles without `noUncheckedIndexedAccess`; with that flag every named read has that type, so the OpenAPI analysis is what refuses it. A header is read by its name in
any case. A body field is read only when the request sent it, so an optional field named `constructor` or `toString` is absent when it is left out. The sources may be destructured (`({ query, body }) => …`); the
OpenAPI analysis fails for a field it cannot read, naming the field and the fix.

```typescript
import { Hono } from 'hono';
import { z } from 'zod';

import { validate } from '@sdk-it/hono/runtime';

const app = new Hono();

app.post(
  '/users/:userId/books',
  validate('application/json', (payload) => ({
    userId: { select: payload.params.userId, against: z.uuid() },
    page: {
      select: payload.query.page,
      against: z.coerce.number().int().min(1).default(1),
    },
    categories: {
      select: payload.queries.category,
      against: z.array(z.string()),
    },
    apiKey: {
      select: payload.headers['x-api-key'],
      against: z.string().min(32),
    },
    title: { select: payload.body.title, against: z.string().min(1) },
    metadata: {
      select: payload.body.metadata,
      against: z.object({
        isbn: z.string(),
        publishedYear: z.number().int(),
      }),
    },
  })),
  (c) => {
    const { userId, page, categories, apiKey, title, metadata } = c.var.input;
    return c.json({ userId, page, categories, apiKey, title, metadata }, 201);
  },
);
```

The optional first argument enforces the request content type before
validation:

```typescript
validate('application/json', (payload) => ({
  name: { select: payload.body.name, against: z.string() },
}));
```

Supported enforced content types are:

- `application/json`
- `application/x-www-form-urlencoded`
- `multipart/form-data`
- `text/plain`

Query and path values arrive as strings. Use Zod coercion when the parsed value
should be a number, boolean, or another non-string type.
The query string `"null"` stays a string unless a schema explicitly transforms it.
Malformed JSON throws an HTTP 400 exception with `api/invalid-json` in its cause.
Malformed content-type headers return 415 with `api/unsupported-media-type`.
Selecting a body field from JSON null, an array, or a scalar returns 400 with
`api/invalid-body`; validate these values through a whole-body schema instead.

The selector runs once per request. `c.var.input` contains Zod's parsed output,
including defaults, transformations, and optional keys.

A field that selects `payload.body` accepts any JSON value, including arrays
and `null`, and the generated OpenAPI documents its schema as the request body.
The analysis fails for a validator that selects both the whole body and body
fields.

### Migrating from the field builder

From 0.53.15 to 0.53.45 a field was a `payload` call. A field is a
`{ select, against }` object again:

```typescript
// 0.53.15 to 0.53.45
validate((payload) => ({
  id: payload.params('id', z.uuid()),
  apiKey: payload.headers('x-api-key', z.string()),
  items: payload.body(z.array(z.string())),
}));

// Now
validate((payload) => ({
  id: { select: payload.params.id, against: z.uuid() },
  apiKey: { select: payload.headers['x-api-key'], against: z.string() },
  items: { select: payload.body, against: z.array(z.string()) },
}));
```

A workspace that never moved to the field builder changes nothing. In an Nx
workspace that did, the `use-select-against` migration rewrites every field of
an inline selector in each `.ts`, `.tsx`, `.mts` and `.cts` file that imports
`validate` or `openapi` from `@sdk-it/hono` or `@sdk-it/hono/runtime`:

```sh
npx nx migrate @sdk-it/hono@latest --from=@sdk-it/hono@0.53.45
npm install
npx nx migrate --run-migrations
```

`--from` makes Nx run the migration whatever version is installed: Nx runs a
package's migrations only above the installed version. Two things can stop the run:

- `nx migrate` writes only the root `package.json`. When an app's own manifest
  pins `@sdk-it/hono`, move that pin by hand, and set `package` of the entry in
  the generated `migrations.json` to the folder npm installed it in, such as
  `./apps/backend/node_modules/@sdk-it/hono`: Nx resolves a migration's package
  from the root only, and fails with `Cannot find module '@sdk-it/hono'`.
- Run by an AI agent, `nx migrate --run-migrations` makes one commit for each
  migration and refuses to start on the default branch. Pass
  `--no-create-commits --no-agentic` to get the changes in the working tree.

`nx migrate` moves every
`@sdk-it/*` package to the same version. The migration keeps the selector's
parameter name, a destructured source's local name and the schema's text, and
moves a comment of the call above the field. It parses with the TypeScript 7.1
API, `@typescript/native` (`npm:typescript@~7.1.2`, which `@sdk-it/generic`,
`@sdk-it/openapi` and `@sdk-it/cli` install). Each part of a selector it cannot
rewrite (a selector passed by name, a chained call, a spread) stays, and its
file and line are listed in the next steps that `nx migrate` prints.

Outside Nx, rewrite each field by hand: `payload.<source>('<name>', schema)`
becomes `{ select: payload.<source>.<name>, against: schema }`, or
`{ select: payload.<source>['<name>'], against: schema }` when the name is no
identifier, and `payload.body(schema)` becomes
`{ select: payload.body, against: schema }`. TypeScript reports each field that
is left, because a `payload` source is no function.

### Validate file uploads

Use `z.instanceof(File)` with `multipart/form-data`:

```typescript
app.post(
  '/users/:userId/avatar',
  validate('multipart/form-data', (payload) => ({
    userId: { select: payload.params.userId, against: z.uuid() },
    avatar: { select: payload.body.avatar, against: z.instanceof(File) },
    caption: { select: payload.body.caption, against: z.string().optional() },
  })),
  (c) => {
    const { userId, avatar, caption } = c.var.input;
    return c.json({
      userId,
      filename: avatar.name,
      size: avatar.size,
      caption,
    });
  },
);
```

Repeated form fields are preserved: a single `files` field is a `File`, while
multiple `files` fields are a `File[]`. A field named `files[]` always produces
an array and is selected with `payload.body['files[]']`. The same rule applies
to repeated URL-encoded fields. Use a Zod schema matching the accepted shape.

### Parse a schema directly

`parse` supports any Zod schema, including unions, arrays, async refinements,
and transformations:

```typescript
import { parse } from '@sdk-it/hono/runtime';

const status = await parse(z.enum(['draft', 'published']), rawStatus);
```

Failed validation throws `HTTPException(400)`. Its cause contains `code`,
`detail`, `errors` grouped by field, and `formErrors` for root-level issues.
Both error collections contain entries
with `message`, `code`, and a dot-joined `path`. Applications choose how to
serialize the exception through their Hono error handler.
The singular `detail` spelling follows
[Problem Details (RFC 9457)](https://www.rfc-editor.org/rfc/rfc9457.html#section-3.1.4)
and .NET's `ProblemDetails.Detail`; the application owns the full response format.

### Enforce a content type without validation

Use `consume` when a route only needs content-type enforcement:

```typescript
import { consume } from '@sdk-it/hono/runtime';

app.post('/upload', consume('multipart/form-data'), async (c) => {
  const body = await c.req.parseBody();
  const file = body.file;
  return c.json({ uploaded: file instanceof File });
});
```

### Send semantic responses

`createOutput` wraps Hono's response methods:

```typescript
import { createOutput } from '@sdk-it/hono/runtime';

app.post('/users', (c) => {
  const output = createOutput(() => c);
  return output.created('/users/123', { id: '123' });
});
```

The helper provides methods for common success and error statuses, redirects,
attachments, and custom headers. It is a runtime utility; use Hono response
methods such as `c.json` on analyzed routes so `responseAnalyzer` can infer
their response bodies and status codes.

## Generate OpenAPI and a client

Create an analyzed route:

```typescript
// src/app.ts
import { Hono } from 'hono';
import { z } from 'zod';

import { validate } from '@sdk-it/hono/runtime';

export const app = new Hono();

/**
 * @openapi listBooks
 * @tags books
 */
app.get(
  '/books',
  validate((payload) => ({
    author: { select: payload.query.author, against: z.string() },
  })),
  (c) => {
    const { author } = c.var.input;
    return c.json([{ title: 'Example', author }]);
  },
);
```

Analyze the backend and generate the client:

```typescript
// openapi.ts
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import { generate } from '@sdk-it/typescript';

using project = openAnalysisProject('./apps/backend/tsconfig.app.json');
const { paths, components, tags } = await analyze(project, {
  responseAnalyzer,
});

const spec = {
  openapi: '3.1.0' as const,
  info: {
    title: 'My API',
    version: '1.0.0',
  },
  paths,
  components,
  tags: tags.map((name) => ({ name })),
};

await writeFile('openapi.json', JSON.stringify(spec, null, 2));
await generate(spec, {
  output: resolve('client'),
  name: 'MyApi',
  packageName: '@acme/my-api',
});
```

Run the script with Node.js 24 or newer:

```bash
node openapi.ts
```

The generated client returns response data and throws typed errors:

```typescript
import { Unauthorized, createMyApi } from './client/index.ts';

const client = createMyApi({
  baseUrl: 'http://localhost:3000',
});

try {
  const books = await client.request('GET /books', {
    author: 'John Doe',
  });
  console.log(books);
} catch (error) {
  if (error instanceof Unauthorized) {
    console.error('Authentication is required', error.data);
  } else {
    throw error;
  }
}
```

## Document thrown errors

A route documents what the app's `app.onError` sends for each error it can throw. The analysis takes the branch that narrows the thrown class (`if (error instanceof X)`, or a concise conditional), else the fallthrough, and binds each `error.<member>` the branch reads to the throw site:

```typescript
app.onError((error, c) => {
  if (error instanceof HTTPException) {
    return c.json({ error: error.message, cause: error.cause }, error.status);
  }
  return c.json({ error: 'internal' }, 500);
});

// in a handler
throw new HTTPException(400, {
  message: 'Google authorization belongs to another app',
  cause: { code: 'google/invalid-grant' },
});
```

The route documents a 400 whose `error` is the throw's message and whose `cause.code` is the const `google/invalid-grant`. A member the analysis cannot follow to the throw site is documented by its declared type. A `throw` inside `app.onError` documents nothing.

Each status is one number literal for each throw site. A status read from a table needs a table whose properties are literals:

```typescript
const statusOf = {
  not_found: 404,
  conflict: 409,
} as const satisfies Record<Code, 404 | 409>;

return c.json({ code: error.code }, statusOf[error.code]);
```

Each code the throw site can produce gets its own status. Any other status fails the analysis, naming the throw site, the handler and the fix.

An app with no `app.onError` documents Hono's default handler: an `HTTPException` is its message as `text/plain` at its status, and any other error is 500 `text/plain` `Internal Server Error`. An `HTTPException` built with `res: new Response(body, init)` is that Response's body, content type and headers at the exception's status, as its `getResponse` sends them; a `res` that is not such a construction fails the analysis, naming the throw site.

The analysis reads what a throw carries from its construction: `HTTPException`'s status and its `message`, `cause` and `res` options, and the constructor of an error class the program reads as source. A program registers one `app.onError`; a second fails the analysis.

### evlog error catalogs

A route can throw an [evlog](https://www.npmjs.com/package/evlog) catalog error:

```typescript
import { defineErrorCatalog } from 'evlog';

export const billingErrors = defineErrorCatalog('billing', {
  PAYMENT_DECLINED: { status: 402, message: 'Card declined' },
});

// in a handler
throw billingErrors.PAYMENT_DECLINED();
```

`responseAnalyzer` reads each catalog throw with no preset: its `code`, and its `status`, `message`, `why`, `fix` and `link` from the call's options or else the catalog entry. An entry with no status is evlog's 500. The throw is documented as the app's `app.onError` sends it:

```typescript
app.onError((error, c) => {
  if (error instanceof EvlogError) {
    return c.json({ error: error.message, code: error.code }, error.status);
  }
  throw error;
});
```

The route documents a 402 whose `error` is `Card declined` and whose `code` is the entry's code. With no `app.onError`, a catalog throw is Hono's default 500 `text/plain`, since an `EvlogError` has no `getResponse`.
