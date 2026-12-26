import { test } from '@zukhruf/parameterized-test';
import { Hono } from 'hono';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { notRef } from '@sdk-it/core';
import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import {
  AnalyzedDocument,
  type Endpoint,
  analysisWorkspace,
  analyzedDocument,
  loadGeneratedModule,
} from '@sdk-it/testing';

/** Analyzes `route.ts` and returns its document. */
function documented(
  route: string,
  files: Record<string, string> = {},
): Promise<AnalyzedDocument> {
  return analyzedDocument({ 'route.ts': route, ...files }, (project) =>
    analyze(project, { responseAnalyzer }),
  );
}

test("a route that throws an error class documents what app.onError's branch for that class sends", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class LlmError extends Error {
  code = 'llm/unavailable';
}
/** @openapi listProviderModels */
app.get('/providers/models', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new LlmError('The provider did not answer');
  }
  return c.json({ models: ['a'] });
});
app.onError((error, c) => {
  if (error instanceof LlmError) {
    return c.json({ error: error.message, cause: { code: error.code } }, 502);
  }
  return c.json({ error: 'Internal Server Error' }, 500);
});
`);

  const body = document.body('GET /providers/models', 502);
  assert.deepStrictEqual(
    document.body('GET /providers/models', 500),
    { $ref: '#/components/schemas/validate500_application_json' },
    "the 500 is validate()'s fallthrough alone; the LlmError adds no body to it",
  );
  assert.equal(
    document.inline(body).oneOf,
    undefined,
    "the 502 is the LlmError branch's one body; no other throw takes that branch",
  );
  assert.deepStrictEqual(document.propertyNames(body).sort(), [
    'cause',
    'error',
  ]);
});

test("a thrown HTTPException documents app.onError's body for it, with the status the throw gives, not Hono's default text", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getMonitor */
app.get('/monitors/:id', validate(() => ({})), (c) => {
  if (!c.req.param('id').startsWith('m_')) {
    throw new HTTPException(422, { message: 'Bad id' });
  }
  return c.json({ id: c.req.param('id') });
});
app.onError((error, c) => {
  if (error instanceof HTTPException) {
    return c.json({ error: { code: 'invalid_argument', message: error.message } }, error.status);
  }
  return c.json({ error: { code: 'internal', message: 'Internal Server Error' } }, 500);
});
`);

  const body = document.body('GET /monitors/{id}', 422);
  assert.deepStrictEqual(document.propertyNames(body), ['error']);
  assert.deepStrictEqual(
    document.property(body, 'error', 'message'),
    { type: 'string', enum: ['Bad id'] },
    "the throw's message literal is bound into the body",
  );
});

test("an HTTPException thrown with no status documents app.onError's branch for it at Hono's default 500", async () => {
  // hono/dist/http-exception.js: constructor(status = 500, options).
  const document = await documented(`import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getMonitor */
app.get('/monitors/:id', validate(() => ({})), (c) => {
  if (!c.req.param('id').startsWith('m_')) {
    throw new HTTPException();
  }
  return c.json({ id: c.req.param('id') });
});
app.onError((error, c) => {
  if (error instanceof HTTPException) {
    return c.json({ error: { code: 'http' }, status: error.status }, error.status);
  }
  return c.json({ error: { code: 'internal' } }, 500);
});
`);

  const body = document.body('GET /monitors/{id}', 500);
  assert.deepStrictEqual(
    document.property(body, 'error', 'code'),
    { type: 'string', enum: ['http'] },
    "the status-less HTTPException takes the HTTPException branch at Hono's 500, not the fallthrough",
  );
  assert.deepStrictEqual(
    document.property(body, 'status'),
    { type: 'number', enum: [500] },
    'a body that sends the default status documents it as the literal 500',
  );
});

test("a thrown error that no app.onError branch narrows documents the handler's fallthrough response", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class QuotaError extends Error {}
class LlmError extends Error {}
/** @openapi createReport */
app.post('/reports', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new QuotaError('Over quota');
  }
  return c.json({ id: 'r1' }, 201);
});
app.onError((error, c) => {
  if (error instanceof LlmError) {
    return c.json({ error: error.message }, 502);
  }
  return c.json({ error: error.message }, 500);
});
`);

  assert.equal(
    document.statuses('POST /reports').includes('502'),
    false,
    'QuotaError is not an LlmError',
  );
  assert.deepStrictEqual(
    document.members(document.body('POST /reports', 500), 'oneOf'),
    [
      { $ref: '#/components/schemas/validate500_application_json' },
      {
        type: 'object',
        properties: { error: { type: 'string', enum: ['Over quota'] } },
        required: ['error'],
        additionalProperties: false,
      },
    ],
    "the fallthrough's body for the QuotaError is documented beside validate()'s",
  );
});

test("a fallthrough of app.onError that sends the same body for the route's throw as for validate()'s is documented once, as the reference to validate()'s", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class QuotaError extends Error {}
/** @openapi createReport */
app.post('/reports', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new QuotaError('Over quota');
  }
  return c.json({ id: 'r1' }, 201);
});
app.onError((error, c) => c.json({ error: { code: 'internal' } }, 500));
`);

  assert.deepStrictEqual(document.body('POST /reports', 500), {
    $ref: '#/components/schemas/validate500_application_json',
  });
});

test("a route whose only throws are validate()'s documents the fallthrough app.onError sends for them, and no branch for a class nothing throws", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class LlmError extends Error {}
/** @openapi getHealth */
app.get('/health', validate(() => ({})), (c) => c.json({ ok: true }));
app.onError((error, c) => {
  if (error instanceof LlmError) {
    return c.json({ error: error.message }, 502);
  }
  return c.json({ error: { code: 'internal' } }, 500);
});
`);

  assert.equal(
    document.statuses('GET /health').includes('502'),
    false,
    'nothing throws an LlmError',
  );
  assert.deepStrictEqual(
    document.propertyNames(document.resolve(document.body('GET /health', 500))),
    ['error'],
    "validate()'s HTTPException falls through to the 500",
  );
});

test('an error that app.onError re-throws documents no response, because Hono sends none and the server adapter answers', async () => {
  // hono-base.js:313-314 hands the re-thrown error to #handleError, which calls the same
  // handler again (271-273); it throws again and app.fetch rejects. @hono/node-server
  // answers that rejection with an empty 500 (listener.mjs:406-407, 484).
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class LlmError extends Error {}
class QuotaError extends Error {}
/** @openapi createReport */
app.post('/reports', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new LlmError('The provider did not answer');
  }
  if (Math.random() > 0.5) {
    throw new QuotaError('Over quota');
  }
  return c.json({ id: 'r1' }, 201);
});
app.onError((error, c) => {
  if (error instanceof LlmError) {
    return c.json({ error: error.message }, 502);
  }
  throw error;
});
`);

  assert.deepStrictEqual(
    document.propertyNames(document.body('POST /reports', 502)),
    ['error'],
    'the LlmError branch is documented',
  );
  assert.equal(
    document.statuses('POST /reports').includes('500'),
    false,
    'the re-thrown QuotaError gets no documented response',
  );
});

test('an HTTPException that app.onError throws documents no response at its status, because a throw inside the handler is never a response', async () => {
  const document = await documented(`import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class LlmError extends Error {}
class QuotaError extends Error {}
/** @openapi createReport */
app.post('/reports', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new LlmError('The provider did not answer');
  }
  if (Math.random() > 0.5) {
    throw new QuotaError('Over quota');
  }
  return c.json({ id: 'r1' }, 201);
});
app.onError((error, c) => {
  if (error instanceof LlmError) {
    return c.json({ error: error.message }, 502);
  }
  throw new HTTPException(418, { message: 'teapot' });
});
`);

  assert.deepStrictEqual(
    document.propertyNames(document.body('POST /reports', 502)),
    ['error'],
    'the LlmError branch is documented',
  );
  assert.equal(
    document.statuses('POST /reports').includes('418'),
    false,
    "the handler's own HTTPException is not a response",
  );
});

test("an error whose class extends the class an app.onError branch narrows documents that branch's body, not the fallthrough", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class LlmError extends Error {}
class QuotaError extends LlmError {}
/** @openapi createReport */
app.post('/reports', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new QuotaError('x');
  }
  return c.json({ id: 'r1' }, 201);
});
app.onError((error, c) => {
  if (error instanceof LlmError) return c.json({ error: error.message }, 502);
  return c.json({ fault: 'internal' }, 500);
});
`);

  const fallthrough = document.body('POST /reports', 500);
  assert.deepStrictEqual(
    document.propertyNames(document.body('POST /reports', 502)),
    ['error'],
    'the QuotaError is an LlmError',
  );
  assert.deepStrictEqual(
    fallthrough,
    { $ref: '#/components/schemas/validate500_application_json' },
    "fault comes only from validate()'s fallthrough, never for the QuotaError",
  );
  assert.deepStrictEqual(
    document.propertyNames(document.resolve(fallthrough)),
    ['fault'],
  );
});

test("a spread that app.onError's body guards with instanceof keeps its properties only for the throws of that class", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class LlmError extends Error {}
class QuotaError extends Error {}
/** @openapi createReport */
app.post('/reports', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new LlmError('The provider did not answer');
  }
  if (Math.random() > 0.5) {
    throw new QuotaError('Over quota');
  }
  return c.json({ id: 'r1' }, 201);
});
app.onError((error, c) =>
  c.json({ error: error.message, ...(error instanceof LlmError && { hint: 'retry' }) }, 500),
);
`);

  const thrown = document
    .members(document.body('POST /reports', 500), 'oneOf')
    .filter(notRef);
  assert.deepStrictEqual(
    thrown.map((body) => document.propertyNames(body)),
    [['error'], ['error', 'hint']],
    'the LlmError has hint and the QuotaError has none',
  );
});

test('a concise app.onError conditional documents its true branch for the class it narrows and its false branch for any other throw', async () => {
  const document = await documented(`import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class QuotaError extends Error {}
/** @openapi getMonitor */
app.get('/monitors/:id', validate(() => ({})), (c) => {
  if (!c.req.param('id').startsWith('m_')) {
    throw new HTTPException(422, { message: 'Bad id' });
  }
  if (Math.random() > 0.5) {
    throw new QuotaError('Over quota');
  }
  return c.json({ id: c.req.param('id') });
});
app.onError((error, c) =>
  error instanceof HTTPException
    ? c.json({ error: { code: 'http', message: error.message } }, error.status)
    : c.json({ fault: 'internal' }, 500),
);
`);

  assert.deepStrictEqual(
    document.propertyNames(document.body('GET /monitors/{id}', 422)),
    ['error'],
    "the 422 carries the conditional's true branch, not the HTTPException options",
  );
  assert.deepStrictEqual(
    document.propertyNames(document.body('GET /monitors/{id}', 500)),
    ['fault'],
    "the QuotaError gets the conditional's false branch",
  );
});

test("a thrown HTTPException's object-literal cause keeps its literals in app.onError's body, so its code is a const", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi continueWithGoogle */
app.post('/auth/google', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new HTTPException(400, {
      message: 'Google authorization belongs to another app',
      cause: { code: 'google/invalid-grant', detail: 'Continue with Google from this app.' },
    });
  }
  return c.json({ ok: true });
});
app.onError((error, c) => {
  if (error instanceof HTTPException) {
    return c.json({ error: error.message, cause: error.cause }, error.status);
  }
  return c.json({ error: 'internal' }, 500);
});
`);

  const [google, ...others] = document
    .members(document.body('POST /auth/google', 400), 'oneOf')
    .filter(notRef);
  assert.ok(google, 'the 400 documents the body of the thrown HTTPException');
  assert.deepStrictEqual(others, [], 'the 400 has no other inline body');
  assert.deepStrictEqual(document.property(google, 'cause', 'code'), {
    type: 'string',
    enum: ['google/invalid-grant'],
  });
  assert.deepStrictEqual(document.property(google, 'error'), {
    type: 'string',
    enum: ['Google authorization belongs to another app'],
  });
});

test('a program that registers app.onError twice fails analyze, naming both handlers', async () => {
  await using workspace = await analysisWorkspace('error-handler-two-', {
    'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
export const admin = new Hono();
/** @openapi getHealth */
app.get('/health', validate(() => ({})), (c) => c.json({ ok: true }));
app.onError((error, c) => c.json({ error: error.message }, 500));
admin.onError((error, c) => c.json({ fault: error.message }, 500));
`,
  });
  using project = openAnalysisProject(workspace.tsconfig);

  await assert.rejects(analyze(project, { responseAnalyzer }), (error) => {
    assert.ok(Error.isError(error));
    assert.match(error.message, /route\.ts:7:\d+/);
    assert.match(error.message, /route\.ts:8:\d+/);
    return true;
  });
});

function refusals(
  table: string,
  send = 'c.json({ code: error.code }, refusalStatus[error.code])',
) {
  return `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
type RefusalCode = 'patient_not_found' | 'already_booked';
${table}
class Refusal extends Error {
  constructor(readonly code: RefusalCode) {
    super(code);
  }
}
/** @openapi book */
app.post('/bookings', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new Refusal(Math.random() > 0.5 ? 'already_booked' : 'patient_not_found');
  }
  return c.json({ id: 'b1' }, 201);
});
app.onError((error, c) => {
  if (error instanceof Refusal) {
    return ${send};
  }
  return c.json({ error: 'internal' }, 500);
});
`;
}

test('a status read from a table annotated with a union of statuses fails analyze, naming the throw site, the status and the fix', async () => {
  await using workspace = await analysisWorkspace('error-handler-status-', {
    'route.ts': refusals(
      `const refusalStatus: Record<RefusalCode, 400 | 404> = { patient_not_found: 404, already_booked: 400 };`,
    ),
  });
  using project = openAnalysisProject(workspace.tsconfig);

  await assert.rejects(analyze(project, { responseAnalyzer }), (error) => {
    assert.ok(Error.isError(error));
    assert.match(error.message, /thrown at \S*route\.ts:14:\d+/);
    assert.match(
      error.message,
      /refusalStatus\[error\.code\], whose type is 400 \| 404/,
    );
    assert.match(
      error.message,
      /Declare refusalStatus as const satisfies Record<RefusalCode, 400 \| 404>/,
    );
    return true;
  });
});

test("the fix for a status table imported from another module names the table's annotation as that module writes it", async () => {
  await using workspace = await analysisWorkspace('error-handler-status-', {
    'statuses.ts': `export type RefusalCode = 'patient_not_found' | 'already_booked';
export const refusalStatus: Record<RefusalCode, 400 | 404> = { patient_not_found: 404, already_booked: 400 };
`,
    'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
import { type RefusalCode, refusalStatus } from './statuses.ts';
export const app = new Hono();
class Refusal extends Error {
  constructor(readonly code: RefusalCode) {
    super(code);
  }
}
/** @openapi book */
app.post('/bookings', validate(() => ({})), (c) => {
  throw new Refusal(Math.random() > 0.5 ? 'already_booked' : 'patient_not_found');
});
app.onError((error, c) => {
  if (error instanceof Refusal) {
    return c.json({ code: error.code }, refusalStatus[error.code]);
  }
  return c.json({ error: 'internal' }, 500);
});
`,
  });
  using project = openAnalysisProject(workspace.tsconfig);

  await assert.rejects(analyze(project, { responseAnalyzer }), (error) => {
    assert.ok(Error.isError(error));
    assert.match(
      error.message,
      /Declare refusalStatus as const satisfies Record<RefusalCode, 400 \| 404>/,
    );
    return true;
  });
});

test('a status read from a table declared as const documents each code at its own status', async () => {
  const document = await documented(
    refusals(
      `const refusalStatus = { patient_not_found: 404, already_booked: 400 } as const satisfies Record<RefusalCode, 400 | 404>;`,
    ),
  );

  const codes = (status: number) =>
    document
      .branches(document.body('POST /bookings', status))
      .flatMap((body) => document.literals(document.property(body, 'code')));
  assert.deepStrictEqual(codes(404), ['patient_not_found']);
  assert.deepStrictEqual(codes(400), ['already_booked']);
});

function helperStatus(body: string) {
  return `import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
function conflict(status: ContentfulStatusCode): never {
  throw new HTTPException(status, { message: 'x' });
}
/** @openapi book */
app.post('/bookings', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    conflict(409);
  }
  return c.json({ id: 'b1' }, 201);
});
app.onError((error, c) => {
  if (error instanceof HTTPException) {
    return c.json(${body}, error.status);
  }
  return c.json({ error: 'internal' }, 500);
});
`;
}

void test.each(
  [
    ['', '{ error: error.message }'],
    [
      ', also when the body reads the status',
      '{ error: error.message, status: error.status }',
    ],
  ],
  ([reads, body]: [string, string]) =>
    test(`an HTTPException whose status is a helper's ContentfulStatusCode parameter fails analyze, naming the throw site and asking for a literal status there${reads}`, async () => {
      await using workspace = await analysisWorkspace('error-handler-status-', {
        'route.ts': helperStatus(body),
      });
      using project = openAnalysisProject(workspace.tsconfig);

      await assert.rejects(analyze(project, { responseAnalyzer }), (error) => {
        assert.ok(Error.isError(error));
        assert.match(error.message, /thrown at \S*route\.ts:7:\d+/);
        assert.match(error.message, /the status error\.status, whose type is /);
        assert.match(
          error.message,
          /Pass a number literal as the status where the error is constructed, at \S*route\.ts:7:\d+/,
        );
        return true;
      });
    }),
);

test('an app.onError handler passed by reference to its function declaration documents its branch for the class a route throws', async () => {
  const document = await documented(`import { Hono, type Context } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class LlmError extends Error {}
/** @openapi listProviderModels */
app.get('/providers/models', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new LlmError('The provider did not answer');
  }
  return c.json({ models: ['a'] });
});
function handleError(error: Error, c: Context) {
  if (error instanceof LlmError) {
    return c.json({ error: error.message }, 502);
  }
  return c.json({ fault: 'internal' }, 500);
}
app.onError(handleError);
`);

  assert.deepStrictEqual(
    document.propertyNames(document.body('GET /providers/models', 502)),
    ['error'],
    'the route documents the 502 handleError sends for its LlmError',
  );
});

test('an app.onError handler that analyze cannot resolve to a function with a body fails analyze, naming the onError call', async () => {
  await using workspace = await analysisWorkspace('error-handler-unresolved-', {
    'route.ts': `import { Hono, type Context } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getHealth */
app.get('/health', validate(() => ({})), (c) => c.json({ ok: true }));
const errorHandlerFor = (name: string) => (error: Error, c: Context) =>
  c.json({ error: name }, 500);
app.onError(errorHandlerFor('api'));
`,
  });
  using project = openAnalysisProject(workspace.tsconfig);

  await assert.rejects(analyze(project, { responseAnalyzer }), (error) => {
    assert.ok(Error.isError(error));
    assert.match(error.message, /app\.onError at \S*route\.ts:8:\d+/);
    assert.match(error.message, /errorHandlerFor\('api'\)/);
    return true;
  });
});

test("a middleware factory's own throw runs when the app is built, so it documents no response, while a throw in the middleware it returns does", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { defineMiddleware } from 'hono/handler';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class Forbidden extends Error {}
const guard = (name: string) => {
  if (!name) throw new Error('name required');
  return defineMiddleware(async (c, next) => {
    if (c.req.header('x-name') !== name) {
      throw new Forbidden('Not allowed');
    }
    await next();
  });
};
/** @openapi getHealth */
app.get('/health', guard('admin'), validate(() => ({})), (c) => c.json({ ok: true }));
app.onError((error, c) => {
  if (error instanceof Forbidden) {
    return c.json({ denied: error.message }, 403);
  }
  if (error instanceof HTTPException) {
    return c.json({ invalid: error.message }, error.status);
  }
  return c.json({ error: 'internal' }, 500);
});
`);

  assert.deepStrictEqual(
    document.propertyNames(document.resolve(document.body('GET /health', 403))),
    ['denied'],
    'the Forbidden the returned middleware throws is documented',
  );
  assert.equal(
    document.statuses('GET /health').includes('500'),
    false,
    "the factory's own throw is not a response",
  );
});

const asConstTable = `const refusalStatus = { patient_not_found: 404, already_booked: 400 } as const satisfies Record<RefusalCode, 400 | 404>;`;

test("a status read from an as-const table at a code the body does not send documents a response at each code's status", async () => {
  const document = await documented(
    refusals(
      asConstTable,
      'c.json({ error: error.message }, refusalStatus[error.code])',
    ),
  );

  assert.deepStrictEqual(
    document.propertyNames(document.body('POST /bookings', 404)),
    ['error'],
  );
  assert.deepStrictEqual(
    document.propertyNames(document.body('POST /bookings', 400)),
    ['error'],
  );
});

test("a status that a conditional on the error's code decides documents each code at the status its branch sends", async () => {
  const document = await documented(
    refusals(
      asConstTable,
      "c.json({ code: error.code }, error.code === 'patient_not_found' ? 404 : 400)",
    ),
  );

  const codes = (status: number) =>
    document
      .branches(document.body('POST /bookings', status))
      .flatMap((body) => document.literals(document.property(body, 'code')));
  assert.deepStrictEqual(codes(404), ['patient_not_found']);
  assert.deepStrictEqual(codes(400), ['already_booked']);
});

test('a status read from an as-const table at a key that is no literal fails analyze, saying the key is the problem, not the table', async () => {
  await using workspace = await analysisWorkspace('error-handler-status-', {
    'route.ts': refusals(
      asConstTable,
      'c.json({ code: error.code }, refusalStatus[error.message as RefusalCode])',
    ),
  });
  using project = openAnalysisProject(workspace.tsconfig);

  await assert.rejects(analyze(project, { responseAnalyzer }), (error) => {
    assert.ok(Error.isError(error));
    assert.match(
      error.message,
      /The key error\.message as RefusalCode has the type RefusalCode, not one literal/,
    );
    assert.doesNotMatch(error.message, /Declare refusalStatus as const/);
    return true;
  });
});

test("an onError or notFound method of an object that is not a Hono app registers no app handler, and the app's own handlers still document", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class LlmError extends Error {}
interface Reply {
  json(body: unknown, status: number): Response;
}
class Socket {
  onError(callback: (error: Error) => void) {
    return callback;
  }
  notFound(callback: (reply: Reply) => Response) {
    return callback;
  }
}
const socket = new Socket();
declare const reconnect: (error: Error) => void;
socket.onError(reconnect);
socket.notFound((reply) => reply.json({ socket: true }, 404));
/** @openapi getModel */
app.get('/models/:id', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new LlmError('The provider did not answer');
  }
  if (Math.random() > 0.5) {
    return c.notFound();
  }
  return c.json({ id: 'm1' });
});
app.notFound((c) => c.json({ missing: true }, 404));
app.onError((error, c) =>
  error instanceof LlmError
    ? c.json({ error: error.message }, 502)
    : c.json({ fault: 'internal' }, 500),
);
`);

  assert.deepStrictEqual(
    document.propertyNames(document.body('GET /models/{id}', 502)),
    ['error'],
    "the app's onError documents the LlmError",
  );
  assert.deepStrictEqual(
    document
      .branches(document.body('GET /models/{id}', 404))
      .map((body) => document.propertyNames(body)),
    [['missing']],
    "c.notFound() documents only the app's notFound body",
  );
});

test("an onError or notFound method that a package named hono declares, on an object that is not the program's Hono app, registers no app handler", async () => {
  const document = await documented(
    `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
import { Socket } from './vendor/socket.ts';
export const app = new Hono();
class LlmError extends Error {}
const socket = new Socket();
declare const reconnect: (error: Error) => void;
socket.onError(reconnect);
socket.notFound(() => Response.json({ socket: true }, { status: 404 }));
/** @openapi getModel */
app.get('/models/:id', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new LlmError('The provider did not answer');
  }
  if (Math.random() > 0.5) {
    return c.notFound();
  }
  return c.json({ id: 'm1' });
});
app.notFound((c) => c.json({ missing: true }, 404));
app.onError((error, c) =>
  error instanceof LlmError
    ? c.json({ error: error.message }, 502)
    : c.json({ fault: 'internal' }, 500),
);
`,
    {
      'vendor/package.json': '{ "name": "hono" }',
      'vendor/socket.ts': `export class Socket {
  onError(callback: (error: Error) => void) {
    return callback;
  }
  notFound(callback: () => Response) {
    return callback;
  }
}
`,
    },
  );

  assert.deepStrictEqual(
    document.propertyNames(document.body('GET /models/{id}', 502)),
    ['error'],
    "the app's onError documents the LlmError",
  );
  assert.deepStrictEqual(
    document
      .branches(document.body('GET /models/{id}', 404))
      .map((body) => document.propertyNames(body)),
    [['missing']],
    "c.notFound() documents only the app's notFound body",
  );
});

const branch =
  "error instanceof LlmError ? c.json({ error: error.message }, 502) : c.json({ fault: 'internal' }, 500)";

void test.each(
  [
    [
      'a property whose value is an arrow function',
      `const handlers = { handleError: (error: Error, c: Context) => ${branch} };`,
    ],
    [
      'a shorthand property',
      `const handleError = (error: Error, c: Context) => ${branch};\nconst handlers = { handleError };`,
    ],
    [
      'a method',
      `const handlers = {\n  handleError(error: Error, c: Context) {\n    return ${branch};\n  },\n};`,
    ],
  ] as const,
  ([form, handlers]) =>
    test(`an app.onError handler held in an object as ${form} documents its branch for the class a route throws`, async () => {
      const document =
        await documented(`import { Hono, type Context } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class LlmError extends Error {}
/** @openapi listProviderModels */
app.get('/providers/models', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new LlmError('The provider did not answer');
  }
  return c.json({ models: ['a'] });
});
${handlers}
app.onError(handlers.handleError);
`);

      assert.deepStrictEqual(
        document.propertyNames(document.body('GET /providers/models', 502)),
        ['error'],
        'the route documents the 502 the held handler sends for its LlmError',
      );
    }),
);

test("validate()'s 400 and 415 document the body app.onError sends for each HTTPException validate() throws, with that throw's message as a const", async () => {
  // validate() throws HTTPException (validator.ts:160, 180, 221, 263-272, 290, 306, 316) and
  // never responds itself, so the app's onError writes the 400 and 415 bodies.
  const document = await documented(`import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
app.onError((error, c) => {
  if (error instanceof HTTPException) {
    return c.json({ problem: error.message }, error.status);
  }
  return c.json({ problem: 'internal' }, 500);
});
/** @openapi createItem */
app.post('/items', validate('application/json', (payload) => ({
  name: payload.body('name', z.string()),
})), (c) => c.json({ ok: true }));
`);

  const invalid = document.body('POST /items', 400);
  const unsupported = document.body('POST /items', 415);
  assert.deepStrictEqual(
    [invalid, unsupported],
    [
      { $ref: '#/components/schemas/validate400_application_json' },
      { $ref: '#/components/schemas/validate415_application_json' },
    ],
  );
  const bodies = [
    document.members(document.resolve(invalid), 'oneOf'),
    [document.resolve(unsupported)],
  ];
  assert.deepStrictEqual(
    bodies.flat().map((body) => document.propertyNames(body)),
    bodies.flat().map(() => ['problem']),
    'each is the body app.onError sends',
  );
  assert.deepStrictEqual(
    bodies.map((sent) =>
      sent.flatMap((body) =>
        document.literals(document.property(body, 'problem')),
      ),
    ),
    [
      ['Invalid JSON body', 'Invalid request body', 'Validation failed'],
      ['Unsupported Media Type'],
    ],
    'each body carries the message of the throw it answers',
  );
});

test("an evlog catalog throw documents app.onError's EvlogError branch at the catalog entry's status, not evlog's own JSON", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { defineErrorCatalog, EvlogError } from 'evlog';
import { validate } from '@sdk-it/hono/runtime';
const billingErrors = defineErrorCatalog('billing', {
  PAYMENT_DECLINED: { status: 402, message: 'Card declined', why: 'The issuer refused the charge' },
});
export const app = new Hono();
/** @openapi pay */
app.post('/pay', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw billingErrors.PAYMENT_DECLINED();
  }
  return c.json({ ok: true });
});
app.onError((error, c) => {
  if (error instanceof EvlogError) {
    return c.json({ error: { code: error.code, message: error.message } }, error.status);
  }
  return c.json({ error: { code: 'internal', message: 'Internal Server Error' } }, 500);
});
`);

  const body = document.inline(document.body('POST /pay', 402));
  assert.deepStrictEqual(document.propertyNames(body), ['error']);
  assert.deepStrictEqual(document.property(body, 'error'), {
    type: 'object',
    properties: {
      code: { enum: ['billing.PAYMENT_DECLINED'], type: 'string' },
      message: { enum: ['Card declined'], type: 'string' },
    },
    required: ['code', 'message'],
    additionalProperties: false,
  });
});

const evlogCatalog = `import { defineErrorCatalog } from 'evlog';
export const billingErrors = defineErrorCatalog('billing', {
  PAYMENT_DECLINED: { status: 402, message: 'Card declined' },
});
`;

/** Requests `path` from the app in `route.ts`, then analyzes it, with no app.onError. */
async function sentAndDocumented(
  route: string,
  path: string,
  files: Record<string, string> = {},
) {
  await using workspace = await analysisWorkspace('unhandled-errors-', {
    'route.ts': route,
    ...files,
  });
  const module = await loadGeneratedModule(join(workspace.path, 'route.ts'));
  const app = module.value('app');
  assert.ok(app instanceof Hono, 'route.ts exports its Hono app');
  const response = await app.request(path);
  const sent = {
    status: response.status,
    mediaType: response.headers.get('content-type')?.split(';')[0],
    body: await response.text(),
  };
  using project = openAnalysisProject(workspace.tsconfig);
  const analysis = await analyze(project, { responseAnalyzer });
  return { sent, document: new AnalyzedDocument(analysis) };
}

test("an HTTPException thrown in an app with no app.onError documents Hono's default: its message as text/plain at its status", async () => {
  const { sent, document } = await sentAndDocumented(
    `import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getItem */
app.get('/item', validate(() => ({})), () => {
  throw new HTTPException(422, { message: 'Bad id' });
});
`,
    '/item',
  );

  assert.deepStrictEqual(sent, {
    status: 422,
    mediaType: 'text/plain',
    body: 'Bad id',
  });
  assert.deepStrictEqual(document.response('GET /item', 422).content, {
    'text/plain': { schema: { type: 'string', enum: ['Bad id'] } },
  });
});

test('an HTTPException thrown with a res in an app with no app.onError documents what that Response sends, its body, content type and headers, not the message', async () => {
  const { sent, document } = await sentAndDocumented(
    `import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getVault */
app.get('/vault', validate(() => ({})), () => {
  throw new HTTPException(401, {
    message: 'Sign in first',
    res: new Response('Unauthorized', {
      status: 401,
      headers: { 'WWW-Authenticate': 'Bearer' },
    }),
  });
});
`,
    '/vault',
  );

  assert.deepStrictEqual(sent, {
    status: 401,
    mediaType: 'text/plain',
    body: 'Unauthorized',
  });
  assert.deepStrictEqual(document.response('GET /vault', 401), {
    description: 'Response for 401',
    content: {
      'text/plain': { schema: { type: 'string', enum: ['Unauthorized'] } },
    },
    headers: { 'WWW-Authenticate': { schema: { type: 'string' } } },
  });
});

test("an HTTPException thrown with a res whose status differs documents the exception's status, which getResponse sends with the res body", async () => {
  const { sent, document } = await sentAndDocumented(
    `import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getVault */
app.get('/vault', validate(() => ({})), () => {
  throw new HTTPException(403, {
    res: new Response('Forbidden', { status: 401 }),
  });
});
`,
    '/vault',
  );

  assert.deepStrictEqual(sent, {
    status: 403,
    mediaType: 'text/plain',
    body: 'Forbidden',
  });
  assert.equal(
    document.statuses('GET /vault').includes('401'),
    false,
    'Hono never sends the res status',
  );
  assert.deepStrictEqual(document.response('GET /vault', 403).content, {
    'text/plain': { schema: { type: 'string', enum: ['Forbidden'] } },
  });
});

test('an HTTPException whose res is no Response construction, thrown in an app with no app.onError, fails analyze naming the throw and the fix', async () => {
  await assert.rejects(
    documented(`import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
declare const unauthorized: Response;
/** @openapi getVault */
app.get('/vault', validate(() => ({})), () => {
  throw new HTTPException(401, { res: unauthorized });
});
`),
    /Hono's default error handler sends the res of the HTTPException thrown at \S*route\.ts:8:\d+, and unauthorized is no new Response\(body, init\)\. Construct the Response in the HTTPException's options, res: new Response\(body, init\), at \S*route\.ts:8:\d+\./,
  );
});

test("an HTTPException thrown with a res in an app with app.onError documents app.onError's response, not the res", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getVault */
app.get('/vault', validate(() => ({})), () => {
  throw new HTTPException(401, {
    message: 'Sign in first',
    res: new Response('Unauthorized', {
      status: 401,
      headers: { 'WWW-Authenticate': 'Bearer' },
    }),
  });
});
app.onError((error, c) => {
  if (error instanceof HTTPException) {
    return c.json({ message: error.message }, error.status);
  }
  return c.json({ message: 'Internal Server Error' }, 500);
});
`);

  const response = document.response('GET /vault', 401);
  assert.deepStrictEqual(Object.keys(response.content ?? {}), [
    'application/json',
  ]);
  assert.equal(response.headers, undefined);
  assert.deepStrictEqual(
    document.property(document.body('GET /vault', 401), 'message'),
    { type: 'string', enum: ['Sign in first'] },
  );
});

test('an HTTPException whose status is not one literal, thrown in an app with no app.onError, fails analyze naming the throw', async () => {
  await assert.rejects(
    documented(`import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
function refuse(code: 400 | 404): never {
  throw new HTTPException(code, { message: 'Refused' });
}
/** @openapi getItem */
app.get('/item', validate(() => ({})), () => refuse(404));
`),
    /Hono's default error handler sends the HTTPException thrown at \S*route\.ts:6:\d+/,
  );
});

test("an app's own class named HTTPException, thrown in an app with no app.onError, documents the response its getResponse sends, not Hono's HTTPException's", async () => {
  const { sent, document } = await sentAndDocumented(
    `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
class HTTPException extends Error {
  readonly status = 418;
  readonly reason: string;
  constructor(reason: string) {
    super('Teapot');
    this.reason = reason;
  }
  getResponse() {
    return new Response(this.message, {
      status: this.status,
      headers: { 'content-type': 'text/plain' },
    });
  }
}
export const app = new Hono();
/** @openapi getTea */
app.get('/tea', validate(() => ({})), () => {
  throw new HTTPException('brewing');
});
`,
    '/tea',
  );

  assert.deepStrictEqual(sent, {
    status: 418,
    mediaType: 'text/plain',
    body: 'Teapot',
  });
  assert.deepStrictEqual(document.response('GET /tea', 418).content, {
    'text/plain': { schema: { type: 'string', enum: ['Teapot'] } },
  });
});

test("an error that is no HTTPException, thrown in an app with no app.onError, documents Hono's default 500 text/plain", async () => {
  const { sent, document } = await sentAndDocumented(
    `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
class QuotaError extends Error {}
export const app = new Hono();
/** @openapi getQuota */
app.get('/quota', validate(() => ({})), () => {
  throw new QuotaError('x');
});
`,
    '/quota',
  );

  assert.deepStrictEqual(sent, {
    status: 500,
    mediaType: 'text/plain',
    body: 'Internal Server Error',
  });
  assert.deepStrictEqual(document.response('GET /quota', 500).content, {
    'text/plain': {
      schema: { type: 'string', enum: ['Internal Server Error'] },
    },
  });
});

test("an evlog catalog throw in an app with no app.onError documents Hono's default 500 text/plain, not the catalog entry's status", async () => {
  const { sent, document } = await sentAndDocumented(
    `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
import { billingErrors } from './catalog.ts';
export const app = new Hono();
/** @openapi pay */
app.get('/pay', validate(() => ({})), () => {
  throw billingErrors.PAYMENT_DECLINED();
});
`,
    '/pay',
    { 'catalog.ts': evlogCatalog },
  );

  assert.deepStrictEqual(sent, {
    status: 500,
    mediaType: 'text/plain',
    body: 'Internal Server Error',
  });
  assert.equal(
    document.statuses('GET /pay').includes('402'),
    false,
    'Hono never sends the entry status',
  );
  assert.deepStrictEqual(document.response('GET /pay', 500).content, {
    'text/plain': {
      schema: { type: 'string', enum: ['Internal Server Error'] },
    },
  });
});

const clinicalRefusals = `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
type RefusalCode = 'patient_not_found' | 'reading_out_of_range' | 'already_booked';
const refusalMessage: Record<RefusalCode, string> = {
  patient_not_found: 'This patient does not exist.',
  reading_out_of_range: 'The reading is out of range.',
  already_booked: 'The slot is already booked.',
};
const refusalStatus = {
  patient_not_found: 404,
  reading_out_of_range: 400,
  already_booked: 409,
} as const satisfies Record<RefusalCode, 400 | 404 | 409>;
class ClinicalRefusal extends Error {
  readonly code: RefusalCode;
  constructor(code: RefusalCode, options?: ErrorOptions) {
    super(refusalMessage[code], options);
    this.code = code;
  }
}
class ReadingRefused extends ClinicalRefusal {
  constructor(readonly problems: string[]) {
    super('reading_out_of_range');
  }
}
/** @openapi getPatient */
app.get('/patients', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new ClinicalRefusal('patient_not_found');
  }
  return c.json({ id: 'p1' });
});
/** @openapi recordReading */
app.post('/readings', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new ReadingRefused(['systolic above 300']);
  }
  return c.json({ id: 'r1' }, 201);
});
app.onError((error, c) => {
  if (error instanceof ClinicalRefusal) {
    BODY
  }
  return c.json({ error: 'internal' }, 500);
});
`;

test("an error class whose constructor assigns its code from a parameter documents each throw at the status its code reads from an as-const table, through a subclass's super call", async () => {
  const document = await documented(
    clinicalRefusals.replace(
      'BODY',
      'return c.json({ error: error.message }, refusalStatus[error.code]);',
    ),
  );

  assert.deepStrictEqual(
    document.propertyNames(document.body('GET /patients', 404)),
    ['error'],
    "getPatient's ClinicalRefusal is a 404",
  );
  assert.deepStrictEqual(
    document
      .statuses('GET /patients')
      .filter((status) => ['400', '409'].includes(status)),
    [],
    'getPatient throws no other refusal code',
  );
  assert.deepStrictEqual(
    document.propertyNames(document.body('POST /readings', 400)),
    ['error'],
    "recordReading's ReadingRefused passes reading_out_of_range to super, a 400",
  );
  assert.deepStrictEqual(
    document
      .statuses('POST /readings')
      .filter((status) => ['404', '409'].includes(status)),
    [],
    'recordReading throws no other refusal code',
  );
});

test("an error class's code that its constructor assigns from a parameter documents as each throw site's const, one app.onError body per throw, with a guarded spread's property only for the subclass", async () => {
  const document = await documented(
    clinicalRefusals.replace(
      'BODY',
      `return c.json(
      {
        error: error.message,
        cause: {
          code: error.code,
          ...((error instanceof ReadingRefused) && { problems: error.problems }),
        },
      },
      422,
    );`,
    ),
  );

  const refusalCause = (endpoint: Endpoint) => {
    const body = document.inline(document.body(endpoint, 422));
    assert.equal(body.oneOf, undefined, 'each route throws one refusal code');
    return document.property(body, 'cause');
  };
  const patient = refusalCause('GET /patients');
  const reading = refusalCause('POST /readings');
  assert.deepStrictEqual(document.property(patient, 'code'), {
    type: 'string',
    enum: ['patient_not_found'],
  });
  assert.equal(document.propertyNames(patient).includes('problems'), false);
  assert.deepStrictEqual(document.property(reading, 'code'), {
    type: 'string',
    enum: ['reading_out_of_range'],
  });
  assert.ok(
    document.propertyNames(reading).includes('problems'),
    "ReadingRefused's problems parameter property is in its cause",
  );
});

test("a parameter property documents the argument its throw gives, a missing argument its parameter's initializer, and a mutable field its initializer's literal", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class QuotaError extends Error {
  kind = 'quota/exceeded';
  constructor(
    readonly plan: 'free' | 'pro',
    readonly retryAfter = 60,
  ) {
    super('Quota exceeded');
  }
}
/** @openapi getQuota */
app.get('/quota', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new QuotaError('free');
  }
  return c.json({ left: 1 });
});
app.onError((error, c) => {
  if (error instanceof QuotaError) {
    return c.json(
      { kind: error.kind, plan: error.plan, retryAfter: error.retryAfter },
      429,
    );
  }
  return c.json({ error: 'internal' }, 500);
});
`);

  const body = document.inline(document.body('GET /quota', 429));
  assert.equal(body.oneOf, undefined, 'the route throws the free plan alone');
  assert.deepStrictEqual(document.property(body, 'plan'), {
    type: 'string',
    enum: ['free'],
  });
  assert.deepStrictEqual(document.property(body, 'retryAfter'), {
    type: 'number',
    enum: [60],
  });
  assert.deepStrictEqual(document.property(body, 'kind'), {
    type: 'string',
    enum: ['quota/exceeded'],
  });
});

test("a static field is the class's, not the thrown instance's, so a same-named instance field documents the member", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class LimitError extends Error {
  code = 'limit/hit';
  static code = 'limit/class';
}
/** @openapi getLimit */
app.get('/limit', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new LimitError('Limit hit');
  }
  return c.json({ left: 1 });
});
app.onError((error, c) => {
  if (error instanceof LimitError) {
    return c.json({ code: error.code }, 429);
  }
  return c.json({ error: 'internal' }, 500);
});
`);

  const body = document.inline(document.body('GET /limit', 429));
  assert.deepStrictEqual(document.property(body, 'code'), {
    type: 'string',
    enum: ['limit/hit'],
  });
});

test('an error class in another module that copies its status and code from an options object documents the throw at that status with its code and message as consts', async () => {
  const document = await documented(
    `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
import { LlmError } from './errors.ts';
export const app = new Hono();
/** @openapi listProviderModels */
app.get('/providers/models', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new LlmError({
      code: 'llm/unavailable',
      message: 'The provider did not answer',
      httpStatus: 502,
    });
  }
  return c.json({ models: ['a'] });
});
app.onError((error, c) => {
  if (error instanceof LlmError) {
    return c.json(
      { error: error.message, cause: { code: error.code } },
      error.httpStatus,
    );
  }
  return c.json({ error: 'internal' }, 500);
});
`,
    {
      'errors.ts': `export class LlmError extends Error {
  readonly code: string;
  readonly httpStatus: 400 | 502;
  constructor(options: { code: string; message: string; httpStatus: 400 | 502 }) {
    super(options.message);
    this.code = options.code;
    this.httpStatus = options.httpStatus;
  }
}
`,
    },
  );

  assert.equal(
    document.statuses('GET /providers/models').includes('400'),
    false,
    'the throw gives 502, not 400',
  );
  const body = document.inline(document.body('GET /providers/models', 502));
  assert.deepStrictEqual(document.property(body, 'error'), {
    type: 'string',
    enum: ['The provider did not answer'],
  });
  assert.deepStrictEqual(document.property(body, 'cause', 'code'), {
    type: 'string',
    enum: ['llm/unavailable'],
  });
});

test("a thrown call to a function that returns an HTTPException documents Hono's default at the status the call passes", async () => {
  const { sent, document } = await sentAndDocumented(
    `import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
function refusal(status: ContentfulStatusCode, message = 'Already booked') {
  return new HTTPException(status, { message });
}
/** @openapi getBooking */
app.get('/booking', validate(() => ({})), () => {
  throw refusal(409);
});
`,
    '/booking',
  );

  assert.deepStrictEqual(sent, {
    status: 409,
    mediaType: 'text/plain',
    body: 'Already booked',
  });
  assert.deepStrictEqual(document.response('GET /booking', 409).content, {
    'text/plain': { schema: { type: 'string', enum: ['Already booked'] } },
  });
});

void test.each(
  [
    ['a ?? b', 'refusalOf(error) ?? error'],
    ['a || b', 'refusalOf(error) || error'],
    ['a conditional', 'refusalOf(error) ? refusalOf(error)! : error'],
  ] as const,
  ([form, thrown]) =>
    test(`a throw of ${form} documents each operand: the HTTPException a call returns at its status`, async () => {
      const { sent, document } = await sentAndDocumented(
        `import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
function refusalOf(error: unknown): HTTPException | undefined {
  return new HTTPException(409, { message: 'Already booked', cause: error });
}
/** @openapi getBooking */
app.get('/booking', validate(() => ({})), () => {
  try {
    throw new RangeError('duplicate key');
  } catch (error) {
    throw ${thrown};
  }
});
`,
        '/booking',
      );

      assert.deepStrictEqual(sent, {
        status: 409,
        mediaType: 'text/plain',
        body: 'Already booked',
      });
      assert.deepStrictEqual(document.response('GET /booking', 409).content, {
        'text/plain': { schema: { type: 'string', enum: ['Already booked'] } },
      });
    }),
);

test("a caught error that a throw passes on documents what the app sends for an error of its type: Hono's default 500 for unknown", async () => {
  const { sent, document } = await sentAndDocumented(
    `import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
function refusalOf(error: unknown): HTTPException | undefined {
  return error instanceof RangeError
    ? new HTTPException(409, { message: 'Already booked' })
    : undefined;
}
/** @openapi getBooking */
app.get('/booking', validate(() => ({})), (c) => {
  try {
    return c.json(JSON.parse('{'));
  } catch (error) {
    throw refusalOf(error) ?? error;
  }
});
`,
    '/booking',
  );

  assert.deepStrictEqual(sent, {
    status: 500,
    mediaType: 'text/plain',
    body: 'Internal Server Error',
  });
  assert.deepStrictEqual(document.response('GET /booking', 500).content, {
    'text/plain': {
      schema: { type: 'string', enum: ['Internal Server Error'] },
    },
  });
  assert.ok(
    document.statuses('GET /booking').includes('409'),
    'the refusal is documented beside it',
  );
});

test("a thrown call to a helper that returns undefined or one construction documents that construction at its status, as Meddit's refusalOf does", async () => {
  const { sent, document } = await sentAndDocumented(
    `import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
function refusalOf(error: unknown): HTTPException | undefined {
  if (!(error instanceof RangeError)) return undefined;
  return error.message !== 'duplicate key'
    ? undefined
    : new HTTPException(409, { message: 'Already booked', cause: error });
}
/** @openapi getBooking */
app.get('/booking', validate(() => ({})), () => {
  try {
    throw new RangeError('duplicate key');
  } catch (error) {
    throw refusalOf(error) ?? error;
  }
});
`,
    '/booking',
  );

  assert.deepStrictEqual(sent, {
    status: 409,
    mediaType: 'text/plain',
    body: 'Already booked',
  });
  assert.deepStrictEqual(document.response('GET /booking', 409).content, {
    'text/plain': { schema: { type: 'string', enum: ['Already booked'] } },
  });
});

void test.each(
  [
    [
      'with no constructor of its own',
      'class Conflict extends HTTPException {}',
      "new Conflict(409, { message: 'b1' })",
    ],
    [
      'whose constructor passes a status to super',
      'class Conflict extends HTTPException {\n  constructor(id: string) {\n    super(409, { message: id });\n  }\n}',
      "new Conflict('b1')",
    ],
  ] as const,
  ([shape, declaration, construction]) =>
    test(`a thrown subclass of HTTPException ${shape} documents Hono's default at the status its construction gives HTTPException`, async () => {
      const { sent, document } = await sentAndDocumented(
        `import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
${declaration}
/** @openapi getBooking */
app.get('/booking', validate(() => ({})), () => {
  throw ${construction};
});
`,
        '/booking',
      );

      assert.deepStrictEqual(sent, {
        status: 409,
        mediaType: 'text/plain',
        body: 'b1',
      });
      assert.deepStrictEqual(document.response('GET /booking', 409).content, {
        'text/plain': { schema: { type: 'string', enum: ['b1'] } },
      });
    }),
);

test("an HTTPException thrown with no message documents Hono's default body as the empty text it sends", async () => {
  const { sent, document } = await sentAndDocumented(
    `import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
/** @openapi getItem */
app.get('/item', validate(() => ({})), () => {
  throw new HTTPException(404);
});
`,
    '/item',
  );

  assert.deepStrictEqual(sent, {
    status: 404,
    mediaType: 'text/plain',
    body: '',
  });
  assert.deepStrictEqual(document.response('GET /item', 404).content, {
    'text/plain': { schema: { type: 'string', enum: [''] } },
  });
});

const refusalsWithLocalCause = (
  declaration: 'const' | 'let',
) => `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono<{
  Variables: { log?: { warn(message: string, fields: object): void } };
}>();
type RefusalCode = 'patient_not_found' | 'reading_refused' | 'intake_refused' | 'already_booked';
const refusalMessage: Record<RefusalCode, string> = {
  patient_not_found: 'This patient does not exist.',
  reading_refused: 'The reading is refused.',
  intake_refused: 'The intake is refused.',
  already_booked: 'The slot is already booked.',
};
const refusalStatus = {
  patient_not_found: 404,
  reading_refused: 400,
  intake_refused: 400,
  already_booked: 409,
} as const satisfies Record<RefusalCode, 400 | 404 | 409>;
class ClinicalRefusal extends Error {
  readonly code: RefusalCode;
  constructor(code: RefusalCode, options?: ErrorOptions) {
    super(refusalMessage[code], options);
    this.name = 'ClinicalRefusal';
    this.code = code;
  }
}
class ReadingRefused extends ClinicalRefusal {
  readonly problems: string[];
  constructor(problems: string[]) {
    super('reading_refused');
    this.name = 'ReadingRefused';
    this.problems = problems;
  }
}
class IntakeRefused extends ClinicalRefusal {
  readonly problems: { at: string; refusal: RefusalCode }[];
  constructor(problems: { at: string; refusal: RefusalCode }[], options?: ErrorOptions) {
    super('intake_refused', options);
    this.name = 'IntakeRefused';
    this.problems = problems;
  }
}
/** @openapi getPatient */
app.get('/patients', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new ClinicalRefusal('patient_not_found');
  }
  return c.json({ id: 'p1' });
});
/** @openapi recordReading */
app.post('/readings', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new ReadingRefused(['systolic above 300']);
  }
  return c.json({ id: 'r1' }, 201);
});
app.onError((error, c) => {
  if (error instanceof ClinicalRefusal) {
    ${declaration} cause = {
      code: error.code,
      detail: error.message,
      ...((error instanceof ReadingRefused ||
        error instanceof IntakeRefused) && { problems: error.problems }),
    };
    c.get('log')?.warn(error.message, { cause });
    return c.json({ error: error.message, cause }, refusalStatus[error.code]);
  }
  return c.json({ error: 'internal' }, 500);
});
`;

test("a const that app.onError's branch declares from the error is documented per throw site, so a refusal's cause has its own code and only a subclass that carries problems documents them", async () => {
  const document = await documented(refusalsWithLocalCause('const'));

  const refusalStatuses = (endpoint: Endpoint) =>
    document
      .statuses(endpoint)
      .filter((status) => ['400', '404', '409'].includes(status));
  assert.deepStrictEqual(
    [refusalStatuses('GET /patients'), refusalStatuses('POST /readings')],
    [['404'], ['400']],
    'each route documents the one status its refusal code reads',
  );
  const patientBody = document.inline(document.body('GET /patients', 404));
  const readingBody = document.inline(document.body('POST /readings', 400));
  assert.equal(patientBody.oneOf, undefined, 'getPatient throws one code');
  assert.equal(readingBody.oneOf, undefined, 'recordReading throws one code');
  const patientCause = document.property(patientBody, 'cause');
  const readingCause = document.property(readingBody, 'cause');
  assert.deepStrictEqual(document.property(patientCause, 'code'), {
    type: 'string',
    enum: ['patient_not_found'],
  });
  assert.deepStrictEqual(document.property(readingCause, 'code'), {
    type: 'string',
    enum: ['reading_refused'],
  });
  assert.deepStrictEqual(
    document.property(patientCause, 'detail'),
    { type: 'string' },
    'the message is refusalMessage[code], a Record of strings',
  );
  assert.equal(
    document.propertyNames(patientCause).includes('problems'),
    false,
    'a plain ClinicalRefusal never sends problems',
  );
  assert.deepStrictEqual(document.inline(patientCause).required?.toSorted(), [
    'code',
    'detail',
  ]);
  assert.deepStrictEqual(document.property(readingCause, 'problems'), {
    type: 'array',
    items: { type: 'string' },
  });
  assert.deepStrictEqual(document.inline(readingCause).required?.toSorted(), [
    'code',
    'detail',
    'problems',
  ]);
});

test("a let that app.onError's branch declares from the error is documented by its type, since a let can be reassigned before it is sent", async () => {
  const document = await documented(refusalsWithLocalCause('let'));

  const patientCause = document.property(
    document.body('GET /patients', 404),
    'cause',
  );
  assert.deepStrictEqual(
    document.property(patientCause, 'code'),
    {
      anyOf: [
        { type: 'string', enum: ['already_booked'] },
        { type: 'string', enum: ['intake_refused'] },
        { type: 'string', enum: ['patient_not_found'] },
        { type: 'string', enum: ['reading_refused'] },
      ],
    },
    "the let's code is every RefusalCode",
  );
  assert.ok(
    document.propertyNames(patientCause).includes('problems'),
    "the let's type has the problems its spread may add",
  );
});

const bookingRefusedWith = (body: string) => `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class Refusal extends Error {
  readonly code: 'slot_taken' | 'slot_closed';
  constructor(code: 'slot_taken' | 'slot_closed') {
    super('The slot is refused.');
    this.code = code;
  }
}
/** @openapi bookSlot */
app.post('/slots', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw new Refusal(Math.random() > 0.5 ? 'slot_taken' : 'slot_closed');
  }
  return c.json({ id: 's1' }, 201);
});
app.onError((error, c) => {
  if (error instanceof Refusal) {
    ${body}
  }
  return c.json({ error: 'internal' }, 500);
});
`;

test('a code that app.onError reads only through a const that another const names documents one body for each code the throw may give, as the same read written in place does', async () => {
  const document = await documented(
    bookingRefusedWith(`const code = error.code;
    const cause = { code };
    return c.json({ cause }, 409);`),
  );

  assert.deepStrictEqual(
    document
      .members(document.body('POST /slots', 409), 'oneOf')
      .map((member) => document.property(member, 'cause', 'code')),
    [
      { type: 'string', enum: ['slot_closed'] },
      { type: 'string', enum: ['slot_taken'] },
    ],
  );
});

test("a const that app.onError's branch declares from the error and names inside its own initializer documents one body for each code, its own name read by its type", async () => {
  const document = await documented(
    bookingRefusedWith(`const cause = { retry: () => cause, code: error.code };
    return c.json({ cause }, 409);`),
  );

  assert.deepStrictEqual(
    document
      .members(document.body('POST /slots', 409), 'oneOf')
      .map((member) => document.property(member, 'cause')),
    ['slot_closed', 'slot_taken'].map((code) => ({
      type: 'object',
      properties: { code: { type: 'string', enum: [code] } },
      required: ['code'],
      additionalProperties: false,
    })),
    'the function has no JSON form, so retry is left out',
  );
});

void test.each(
  [
    [
      'as a property value',
      'return c.json({ cause: cause }, 409);',
      ['cause', 'code'],
    ],
    ['as the whole body', 'return c.json(cause, 409);', ['code']],
    ['as a spread', 'return c.json({ ...cause }, 409);', ['code']],
  ] as const,
  ([form, body, code]: readonly [
    form: string,
    body: string,
    code: readonly [string, ...string[]],
  ]) =>
    test(`a const that app.onError's branch declares from the error and sends ${form} documents one body for each code the throw may give`, async () => {
      const document = await documented(
        bookingRefusedWith(`const cause = { code: error.code };
    ${body}`),
      );

      assert.deepStrictEqual(
        document
          .members(document.body('POST /slots', 409), 'oneOf')
          .map((member) => document.property(member, ...code)),
        [
          { type: 'string', enum: ['slot_closed'] },
          { type: 'string', enum: ['slot_taken'] },
        ],
      );
    }),
);

/** A route that throws `thrown`, under an app.onError that sends the error itself as the cause of its 500, as deepagents' evals-web-runner does. */
function sendsErrorAsCause(thrown: string) {
  return `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
class QuotaError extends Error {
  readonly plan = 'free';
}
const marker = Symbol('MarkedError');
class MarkedError extends Error {
  readonly plan = 'pro';
  [marker]: true;
  constructor(message: string) {
    super(message);
    this[marker] = true;
  }
}
/** @openapi getQuota */
app.get('/quota', validate(() => ({})), (c) => {
  if (Math.random() > 0.5) {
    throw ${thrown};
  }
  return c.json({ used: 1 });
});
app.onError((error, c) => {
  return c.json({ error: 'Internal Server Error', cause: error }, 500);
});
`;
}

/** The schema of the cause the route's own throw sends in its 500, through a `$ref` into components. */
function routeCause(document: AnalyzedDocument) {
  const [route, ...others] = document
    .members(document.body('GET /quota', 500), 'oneOf')
    .filter(
      (member) =>
        member.$ref !== '#/components/schemas/validate500_application_json',
    );
  assert.ok(route, "the 500 documents the body of the route's own throw");
  assert.deepStrictEqual(others, [], 'the 500 has no other body');
  return document.resolve(document.property(route, 'cause'));
}

test("an Error that app.onError sends as a member documents the empty object JSON.stringify writes for it, since Error's name, message, stack and cause are not enumerable", async () => {
  const document = await documented(sendsErrorAsCause("new Error('x')"));

  assert.deepStrictEqual(routeCause(document), {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  });
});

test("an Error subclass that app.onError sends as a member documents the subclass's own fields and none of Error's", async () => {
  const document = await documented(
    sendsErrorAsCause("new QuotaError('Over quota')"),
  );

  assert.deepStrictEqual(routeCause(document), {
    type: 'object',
    properties: { plan: { type: 'string', enum: ['free'] } },
    required: ['plan'],
    additionalProperties: false,
  });
});

test('an error class field keyed by a symbol is not documented when app.onError sends the error, since JSON.stringify skips symbol keys', async () => {
  const document = await documented(
    sendsErrorAsCause("new MarkedError('Marked')"),
  );

  assert.deepStrictEqual(routeCause(document), {
    type: 'object',
    properties: { plan: { type: 'string', enum: ['pro'] } },
    required: ['plan'],
    additionalProperties: false,
  });
});
