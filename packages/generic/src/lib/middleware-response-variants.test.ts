import { test } from '@zukhruf/parameterized-test';
import { Hono } from 'hono';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { SchemaObject } from 'openapi3-ts/oas31';

import { valueAtPointer } from '@sdk-it/core/json-pointer.js';
import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze } from '@sdk-it/generic';
import { responseAnalyzer } from '@sdk-it/hono';
import {
  AnalyzedDocument,
  analysisWorkspace,
  analyzedDocument,
  loadGeneratedModule,
} from '@sdk-it/testing';

/** Analyzes `route.ts` and returns its document. */
function documented(route: string): Promise<AnalyzedDocument> {
  return analyzedDocument({ 'route.ts': route }, (project) =>
    analyze(project, { responseAnalyzer }),
  );
}

/** An app.onError that sends an HTTPException's message and cause as JSON at its status, and re-throws any other error. */
const sendsHttpException = `app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ message: error.message, cause: error.cause }, error.status);
  throw error;
});`;

test("every route using validate() points at one 400 component that lists each of validate()'s bodies once", async (t) => {
  const document = await documented(`import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
${sendsHttpException}
/** @openapi createItem */
app.post('/items', validate('application/json', (payload) => ({
  name: { select: payload.body.name, against: z.string() },
})), (c) => c.json({ ok: true }));
/** @openapi createOther */
app.post('/others', validate('application/json', (payload) => ({
  title: { select: payload.body.title, against: z.string() },
})), (c) => c.json({ ok: true }));
`);

  await test.each(['POST /items', 'POST /others'] as const, (endpoint) =>
    t.test(`${endpoint} points at the component`, () => {
      assert.deepStrictEqual(document.body(endpoint, 400), {
        $ref: '#/components/schemas/validate400_application_json',
      });
    }),
  );
  const bodies = document.members(
    document.component('validate400_application_json'),
    'oneOf',
  );
  assert.ok(bodies.length > 1);
  assert.equal(
    new Set(bodies.map((body) => JSON.stringify(body))).size,
    bodies.length,
  );
});

test("validate()'s 400 component documents its invalid-JSON, invalid-body and validation-failed bodies, the last with its field issues", async () => {
  const document = await documented(`import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
${sendsHttpException}
/** @openapi createItem */
app.post('/items', validate('application/json', (payload) => ({
  name: { select: payload.body.name, against: z.string() },
})), (c) => c.json({ ok: true }));
`);

  const causes = document
    .members(document.component('validate400_application_json'), 'oneOf')
    .map((body) => document.property(body, 'cause'));
  assert.deepStrictEqual(
    causes.map((cause) => document.property(cause, 'code')),
    [
      { type: 'string', enum: ['api/invalid-body'] },
      { type: 'string', enum: ['api/invalid-json'] },
      { type: 'string', enum: ['api/validation-failed'] },
    ],
  );
  const failed = causes.find((cause) =>
    document
      .literals(document.property(cause, 'code'))
      .includes('api/validation-failed'),
  );
  assert.ok(failed);
  const { additionalProperties: issues } = document.inline(
    document.property(failed, 'errors'),
  );
  if (typeof issues !== 'object') {
    assert.fail('the errors have no schema for a field');
  }
  assert.deepStrictEqual(
    new Set(document.propertyNames(document.items(issues))),
    new Set(['code', 'message', 'path']),
  );
});

test("validate()'s 415 component documents exactly the content-type rejections the app sends", async () => {
  await using workspace = await analysisWorkspace('middleware-response-415-', {
    'route.ts': `import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
${sendsHttpException}
/** @openapi listItems */
app.get('/items', validate(() => ({})), (c) => c.json({ items: [] }));
/** @openapi createItem */
app.post('/items', validate('application/json', (payload) => ({
  name: { select: payload.body.name, against: z.string() },
})), (c) => c.json({ ok: true }));
`,
  });
  using project = openAnalysisProject(workspace.tsconfig);
  const document = new AnalyzedDocument(
    await analyze(project, { responseAnalyzer }),
  );
  const module = await loadGeneratedModule(join(workspace.path, 'route.ts'));
  const app = module.value('app');
  assert.ok(app instanceof Hono, 'route.ts exports its Hono app');

  const rejected = await Promise.all([
    app.request('/items', { headers: { 'content-type': 'application/json' } }),
    // A string body would carry text/plain; bytes carry no content type.
    app.request('/items', {
      method: 'POST',
      body: new TextEncoder().encode('{}'),
    }),
    app.request('/items', {
      method: 'POST',
      headers: { 'content-type': ';' },
      body: '{}',
    }),
    app.request('/items', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{}',
    }),
  ]);

  const documentedDetails = document
    .members(document.component('validate415_application_json'), 'oneOf')
    .map((body) => document.inline(document.property(body, 'cause', 'detail')));
  const sentDetails = await Promise.all(
    rejected.map(async (response) => {
      assert.equal(response.status, 415);
      return valueAtPointer(await response.json(), ['cause', 'detail']);
    }),
  );
  const documents = (detail: SchemaObject, sent: unknown) =>
    detail.enum ? detail.enum.includes(sent) : detail.type === typeof sent;
  for (const sent of sentDetails) {
    assert.ok(
      documentedDetails.some((detail) => documents(detail, sent)),
      `${JSON.stringify(sent)} is documented`,
    );
  }
  for (const detail of documentedDetails) {
    assert.ok(
      sentDetails.some((sent) => documents(detail, sent)),
      `${JSON.stringify(detail)} is a detail the app sends`,
    );
  }
  assert.equal(new Set(sentDetails).size, documentedDetails.length);
});

test('a named middleware that rejects with two different bodies for one status documents both in its shared component', async () => {
  const document =
    await documented(`import { Hono, type MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
const authenticate = (): MiddlewareHandler => async (c, next) => {
  const token = c.req.header('authorization');
  if (!token) {
    throw new HTTPException(401, { message: 'Missing token' });
  }
  if (token === 'expired') {
    throw new HTTPException(401, { message: 'Expired token' });
  }
  await next();
};
/** @openapi getAccount */
app.get('/account', authenticate(), validate(() => ({})), (c) => c.json({ id: 'a1' }));
`);

  assert.deepStrictEqual(
    document.body('GET /account', 401, 'text/plain'),
    { $ref: '#/components/schemas/authenticate401_text_plain' },
    "with no app.onError, Hono's default handler sends each HTTPException's message as text",
  );
  const bodies = document.members(
    document.component('authenticate401_text_plain'),
    'oneOf',
  );
  assert.deepStrictEqual(bodies, [
    { type: 'string', enum: ['Expired token'] },
    { type: 'string', enum: ['Missing token'] },
  ]);
});

test('a named middleware that rejects with one body per status keeps that body as its shared component', async (t) => {
  const document =
    await documented(`import { Hono, type MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
const authenticate = (): MiddlewareHandler => async (c, next) => {
  if (!c.req.header('authorization')) {
    throw new HTTPException(401, { message: 'Missing token' });
  }
  await next();
};
/** @openapi getAccount */
app.get('/account', authenticate(), validate(() => ({})), (c) => c.json({ id: 'a1' }));
/** @openapi getProfile */
app.get('/profile', authenticate(), validate(() => ({})), (c) => c.json({ id: 'p1' }));
`);

  await test.each(['GET /account', 'GET /profile'] as const, (endpoint) =>
    t.test(`${endpoint} points at the component`, () => {
      assert.deepStrictEqual(document.body(endpoint, 401, 'text/plain'), {
        $ref: '#/components/schemas/authenticate401_text_plain',
      });
    }),
  );
  assert.deepStrictEqual(document.component('authenticate401_text_plain'), {
    type: 'string',
    enum: ['Missing token'],
  });
});

test('each 400 body the app sends for a rejected request is a body validate() documents', async () => {
  await using workspace = await analysisWorkspace('middleware-response-wire-', {
    'route.ts': `import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
${sendsHttpException}
/** @openapi createItem */
app.post('/items', validate('application/json', (payload) => ({
  name: { select: payload.body.name, against: z.string() },
})), (c) => c.json({ ok: true }));
`,
  });
  using project = openAnalysisProject(workspace.tsconfig);
  const document = new AnalyzedDocument(
    await analyze(project, { responseAnalyzer }),
  );
  const module = await loadGeneratedModule(join(workspace.path, 'route.ts'));
  const app = module.value('app');
  assert.ok(app instanceof Hono, 'route.ts exports its Hono app');

  const rejected = await Promise.all(
    ['{', '[]', '{}'].map(async (body) =>
      app.request('/items', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      }),
    ),
  );

  const documentedCauses = document
    .members(document.component('validate400_application_json'), 'oneOf')
    .map((body) => document.property(body, 'cause'));
  const sentCauses = await Promise.all(
    rejected.map(async (response) => {
      assert.equal(response.status, 400);
      const body: unknown = await response.json();
      return {
        code: valueAtPointer(body, ['cause', 'code']),
        detail: valueAtPointer(body, ['cause', 'detail']),
      };
    }),
  );
  assert.deepStrictEqual(
    new Set(sentCauses.map((cause) => cause.code)),
    new Set(['api/invalid-body', 'api/invalid-json', 'api/validation-failed']),
  );
  for (const { code, detail } of sentCauses) {
    const documentedDetails = documentedCauses
      .filter((cause) =>
        document
          .literals(document.inline(document.property(cause, 'code')))
          .includes(code),
      )
      .flatMap((cause) =>
        document.literals(document.inline(document.property(cause, 'detail'))),
      );
    assert.deepStrictEqual(
      documentedDetails,
      [detail],
      `${JSON.stringify(code)} is documented with the detail the app sends`,
    );
  }
});

test('a middleware passed by reference documents the response it returns on every route it guards', async () => {
  const document =
    await documented(`import { Hono, type MiddlewareHandler } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
export const signedIn: MiddlewareHandler = async (c, next) => {
  if (!c.req.header('authorization')) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  await next();
};
/** @openapi getSettings */
app.get('/settings', signedIn, validate(() => ({})), (c) => c.json({ theme: 'dark' }));
`);

  assert.deepStrictEqual(document.response('GET /settings', 401), {
    description: 'Response for 401',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/signedIn401_application_json' },
      },
    },
  });
  const signedIn = document.component('signedIn401_application_json');
  assert.deepStrictEqual(document.property(signedIn, 'error'), {
    type: 'string',
    enum: ['Unauthorized'],
  });
});

test('a middleware passed by reference that throws documents the thrown response', async () => {
  const document =
    await documented(`import { Hono, type MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validate } from '@sdk-it/hono/runtime';
export const app = new Hono();
const signedIn: MiddlewareHandler = async (c, next) => {
  if (!c.req.header('authorization')) {
    throw new HTTPException(401, { message: 'Missing token' });
  }
  await next();
};
/** @openapi getSettings */
app.get('/settings', signedIn, validate(() => ({})), (c) => c.json({ theme: 'dark' }));
`);

  assert.ok(document.statuses('GET /settings').includes('401'));
});

test('a middleware imported from another file and passed by reference documents its response', async () => {
  const document = await analyzedDocument(
    {
      'session.ts': `import type { MiddlewareHandler } from 'hono';
export const signedIn: MiddlewareHandler = async (c, next) => {
  if (!c.req.header('authorization')) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  await next();
};
`,
      'route.ts': `import { Hono } from 'hono';
import { validate } from '@sdk-it/hono/runtime';
import { signedIn } from './session.ts';
export const app = new Hono();
/** @openapi getSettings */
app.get('/settings', signedIn, validate(() => ({})), (c) => c.json({ theme: 'dark' }));
`,
    },
    (project) => analyze(project, { responseAnalyzer }),
  );

  assert.deepStrictEqual(document.response('GET /settings', 401), {
    description: 'Response for 401',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/signedIn401_application_json' },
      },
    },
  });
});
