import { describe, test } from '@zukhruf/parameterized-test';
import { Hono, type MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import assert from 'node:assert/strict';
import z from 'zod';

import {
  consume,
  openapi,
  parse,
  validate,
  verifyContentType,
} from '@sdk-it/hono/runtime';

// The objects are loose, so a key that the refusal must not have still reaches the test.
const refusalCause = z.looseObject({ code: z.string(), detail: z.string() });

const validationIssue = z.looseObject({
  message: z.string(),
  code: z.string(),
  path: z.string(),
});

const unsupportedMedia = z.object({
  message: z.string(),
  cause: refusalCause,
});

const validationFailure = z.object({
  message: z.string(),
  cause: refusalCause.extend({
    errors: z.record(z.string(), z.array(validationIssue)),
    formErrors: z.array(validationIssue),
  }),
});

function buildApp(handler: MiddlewareHandler) {
  const app = new Hono();
  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return c.json({ message: err.message, cause: err.cause }, err.status);
    }
    return c.json({ message: 'unknown' }, 500);
  });
  app.post('/things', handler, (c) => c.json({ ok: true }));
  app.get('/things', handler, (c) => c.json({ ok: true }));
  return app;
}

async function postJson(app: Hono, body: unknown) {
  return app.request('/things', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const entrypoints: { name: string; middleware: () => MiddlewareHandler }[] = [
  { name: 'validate()', middleware: () => validate(() => ({})) },
  {
    name: "validate('application/json')",
    middleware: () => validate('application/json', () => ({})),
  },
  { name: 'openapi()', middleware: () => openapi(() => ({})) },
  {
    name: "openapi('application/json')",
    middleware: () => openapi('application/json', () => ({})),
  },
  {
    name: "consume('application/json')",
    middleware: () => consume('application/json'),
  },
  {
    name: 'verifyContentType',
    middleware: () => async (c, next) => {
      verifyContentType(c.req.header('content-type'), 'application/json');
      await next();
    },
  },
];

function mediaTypeApp(middleware: MiddlewareHandler) {
  const app = new Hono();
  app.onError((error, c) => {
    if (error instanceof HTTPException) {
      return c.json({ cause: error.cause }, error.status);
    }
    return c.json({ message: error.message }, 500);
  });
  app.post('/', middleware, (c) => c.json({ reached: true }));
  return app;
}

function selectionApp(fallback: () => string) {
  const app = new Hono();
  app.onError((error, c) => {
    if (error instanceof HTTPException)
      return c.json({ cause: error.cause }, error.status);
    return c.json({ message: error.message }, 500);
  });
  app.post(
    '/field',
    validate((payload) => ({
      name: {
        select: payload.body.name,
        against: z.string().default(fallback()),
      },
    })),
    (c) => c.json(c.var.input),
  );
  app.post(
    '/whole',
    validate((payload) => ({
      body: { select: payload.body, against: z.unknown() },
    })),
    (c) => c.json(c.var.input),
  );
  return app;
}

function wholeBodyApp() {
  return new Hono().post(
    '/body',
    validate('application/json', (payload) => ({
      body: {
        select: payload.body,
        against: z.union([
          z.strictObject({ name: z.string() }),
          z.array(z.string()),
          z.string(),
          z.null(),
        ]),
      },
    })),
    (c) => c.json(c.var.input.body),
  );
}

describe('hono validator: body validation', () => {
  test('missing required field returns 400 with field error entry', async () => {
    const middleware = validate((payload) => ({
      name: { select: payload.body.name, against: z.string() },
    }));
    const app = buildApp(middleware);

    const res = await postJson(app, {});
    assert.equal(res.status, 400);

    const body = validationFailure.parse(await res.json());
    assert.equal(body.message, 'Validation failed');
    assert.equal(body.cause.code, 'api/validation-failed');
    assert.equal(body.cause.detail, 'The input data is invalid');
    assert.equal(Object.hasOwn(body.cause, 'details'), false);
    assert.ok(Array.isArray(body.cause.errors.name));
    assert.equal(body.cause.errors.name.length, 1);
    const entry = body.cause.errors.name[0];
    assert.ok(entry);
    assert.equal(entry.code, 'invalid_type');
    assert.equal(entry.path, 'name');
    assert.equal(typeof entry.message, 'string');
  });

  test('error entries expose exactly message/code/path — the v3 fatal field is gone on zod 4 issues', async () => {
    const middleware = validate((payload) => ({
      name: { select: payload.body.name, against: z.string() },
    }));
    const app = buildApp(middleware);

    const res = await postJson(app, {});
    const body = validationFailure.parse(await res.json());
    const entry = body.cause.errors.name?.[0];
    assert.ok(entry);
    assert.deepStrictEqual(Object.keys(entry).sort(), [
      'code',
      'message',
      'path',
    ]);
  });

  test('type mismatch yields invalid_type code', async () => {
    const middleware = validate((payload) => ({
      age: { select: payload.body.age, against: z.number() },
    }));
    const app = buildApp(middleware);

    const res = await postJson(app, { age: 'not-a-number' });
    assert.equal(res.status, 400);
    const body = validationFailure.parse(await res.json());
    const entry = body.cause.errors.age?.[0];
    assert.ok(entry);
    assert.equal(entry.code, 'invalid_type');
    assert.equal(entry.path, 'age');
  });

  test('enum violation reports the offending field', async () => {
    const middleware = validate((payload) => ({
      sort: { select: payload.body.sort, against: z.enum(['asc', 'desc']) },
    }));
    const app = buildApp(middleware);

    const res = await postJson(app, { sort: 'bogus' });
    assert.equal(res.status, 400);
    const body = validationFailure.parse(await res.json());
    assert.ok(Array.isArray(body.cause.errors.sort));
    assert.equal(body.cause.errors.sort.length, 1);
    const entry = body.cause.errors.sort[0];
    assert.ok(entry);
    assert.equal(entry.path, 'sort');
    assert.equal(entry.code, 'invalid_value');
    assert.equal(typeof entry.message, 'string');
    assert.ok(entry.message.length > 0);
  });

  test('nested object failure dot-joins the path', async () => {
    const middleware = validate((payload) => ({
      profile: {
        select: payload.body.profile,
        against: z.object({ email: z.string() }),
      },
    }));
    const app = buildApp(middleware);

    const res = await postJson(app, { profile: {} });
    assert.equal(res.status, 400);
    const body = validationFailure.parse(await res.json());
    const entry = body.cause.errors.profile?.[0];
    assert.ok(entry);
    assert.equal(entry.path, 'profile.email');
    assert.equal(entry.code, 'invalid_type');
  });

  test('multiple field errors surface in fieldErrors map', async () => {
    const middleware = validate((payload) => ({
      name: { select: payload.body.name, against: z.string() },
      age: { select: payload.body.age, against: z.number() },
    }));
    const app = buildApp(middleware);

    const res = await postJson(app, { age: 'no' });
    assert.equal(res.status, 400);
    const body = validationFailure.parse(await res.json());
    assert.ok(body.cause.errors.name, 'name has errors');
    assert.ok(body.cause.errors.age, 'age has errors');
    assert.equal(body.cause.errors.name[0]?.code, 'invalid_type');
    assert.equal(body.cause.errors.age[0]?.code, 'invalid_type');
  });

  test('parse success passes data through and runs handler', async () => {
    const middleware = validate((payload) => ({
      name: { select: payload.body.name, against: z.string() },
    }));
    const app = buildApp(middleware);

    const res = await postJson(app, { name: 'alice' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  });
});

describe('hono validator: content-type handling', () => {
  void test.each(
    entrypoints.flatMap((entrypoint) =>
      ['not-a-media-type', 'application/json; charset'].map((contentType) => ({
        ...entrypoint,
        contentType,
      })),
    ),
    ({ name, middleware, contentType }) =>
      test(`a malformed media type ${JSON.stringify(contentType)} has a distinct client error through ${name}`, async () => {
        const app = mediaTypeApp(middleware());
        const rejected = await app.request('/', {
          method: 'POST',
          headers: { 'content-type': contentType },
          body: '{}',
        });
        assert.equal(rejected.status, 415);
        assert.deepEqual(await rejected.json(), {
          cause: {
            code: 'api/unsupported-media-type',
            detail: 'Invalid content type header',
          },
        });
      }),
  );

  void test.each(entrypoints, ({ name, middleware }) =>
    test(`a media type in another case with a charset reaches the handler through ${name}`, async () => {
      const app = mediaTypeApp(middleware());
      const accepted = await app.request('/', {
        method: 'POST',
        headers: { 'content-type': 'Application/JSON; charset=utf-8' },
        body: '{}',
      });
      assert.equal(accepted.status, 200);
      assert.deepEqual(await accepted.json(), { reached: true });
    }),
  );

  // RFC 9110 §8.3.1 allows an empty parameter and whitespace around ";".
  void test.each(
    entrypoints.flatMap((entrypoint) =>
      [
        'application/json;',
        'application/json; ;charset=utf-8',
        'application/json\t;\tcharset=utf-8',
      ].map((contentType) => ({ ...entrypoint, contentType })),
    ),
    ({ name, middleware, contentType }) =>
      test(`an empty parameter or whitespace around ";" in ${JSON.stringify(contentType)} reaches the handler through ${name}`, async () => {
        const app = mediaTypeApp(middleware());
        const valid = await app.request('/', {
          method: 'POST',
          headers: { 'content-type': contentType },
          body: '{}',
        });
        assert.equal(valid.status, 200, contentType);
        assert.deepEqual(await valid.json(), { reached: true });
      }),
  );

  void test.each(
    [
      [undefined, 'Missing content type header'],
      [
        'text/plain',
        'Expected content type: application/json, but got: text/plain',
      ],
    ] as const,
    ([actual, detail]) =>
      test(`verifyContentType refuses ${JSON.stringify(actual)} with a 415`, () => {
        assert.throws(
          () => verifyContentType(actual, 'application/json'),
          (error) => {
            assert.ok(error instanceof HTTPException);
            assert.equal(error.status, 415);
            assert.deepEqual(error.cause, {
              code: 'api/unsupported-media-type',
              detail,
            });
            return true;
          },
        );
      }),
  );

  test('GET with content-type header is rejected with 415', async () => {
    const middleware = validate((payload) => ({
      q: { select: payload.query.q, against: z.string() },
    }));
    const app = buildApp(middleware);

    const res = await app.request('/things?q=hi', {
      method: 'GET',
      headers: { 'content-type': 'application/json' },
    });

    assert.equal(res.status, 415);
    const body = unsupportedMedia.parse(await res.json());
    assert.equal(body.message, 'Unsupported Media Type');
    assert.equal(body.cause.code, 'api/unsupported-media-type');
    assert.match(body.cause.detail, /GET requests cannot have a content type/);
    assert.equal(Object.hasOwn(body.cause, 'details'), false);
  });

  test('GET with an empty content-type header reaches the handler', async () => {
    const app = buildApp(
      validate((payload) => ({
        q: { select: payload.query.q, against: z.string() },
      })),
    );

    const res = await app.request('/things?q=hi', {
      headers: { 'content-type': '' },
    });

    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  });

  test('unsupported content-type returns 415 when expected type set', async () => {
    const middleware = validate('application/json', (payload) => ({
      name: { select: payload.body.name, against: z.string() },
    }));
    const app = buildApp(middleware);

    const res = await app.request('/things', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hi',
    });

    assert.equal(res.status, 415);
    const body = unsupportedMedia.parse(await res.json());
    assert.equal(body.message, 'Unsupported Media Type');
    assert.equal(body.cause.code, 'api/unsupported-media-type');
    assert.match(body.cause.detail, /Expected content type: application\/json/);
    assert.equal(Object.hasOwn(body.cause, 'details'), false);
  });

  test('missing content-type with expected type returns 415', async () => {
    const middleware = validate('application/json', (payload) => ({
      name: { select: payload.body.name, against: z.string() },
    }));
    const app = buildApp(middleware);

    const res = await app.request('/things', { method: 'POST' });

    assert.equal(res.status, 415);
    const body = unsupportedMedia.parse(await res.json());
    assert.equal(body.cause.detail, 'Missing content type header');
    assert.equal(Object.hasOwn(body.cause, 'details'), false);
  });

  test('unknown content-type falls through to empty body validation', async () => {
    const middleware = validate((payload) => ({
      name: { select: payload.body.name, against: z.string() },
    }));
    const app = buildApp(middleware);

    const res = await app.request('/things', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: 'binary-blob',
    });

    assert.equal(res.status, 400);
    const body = validationFailure.parse(await res.json());
    assert.ok(body.cause.errors.name, 'name field error present');
    assert.equal(body.cause.errors.name[0]?.code, 'invalid_type');
    assert.equal(body.cause.errors.name[0].path, 'name');
  });
});

describe('hono validator: canonical request handling', () => {
  void test.each([null, [], ['value'], 'text', 42, false], (value) =>
    test(`a field selection over the non-object body ${JSON.stringify(value)} fails without changing the whole-body value`, async () => {
      const app = selectionApp(() => 'first');
      const init = {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(value),
      };
      const rejected = await app.request('/field', init);
      assert.equal(rejected.status, 400);
      assert.deepEqual(await rejected.json(), {
        cause: {
          code: 'api/invalid-body',
          detail: 'Request body must be an object when selecting fields.',
        },
      });
      const whole = await app.request('/whole', init);
      assert.equal(whole.status, 200);
      assert.deepEqual(await whole.json(), { body: value });
    }),
  );

  test('a field selection builds its schema per request', async () => {
    let fallback = 'first';
    const app = selectionApp(() => fallback);
    const step = async (value: Record<string, string>, expected: string) => {
      const response = await app.request('/field', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(value),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { name: expected });
    };

    await step({ name: 'alice' }, 'alice');
    await step({}, 'first');
    fallback = 'second';
    await step({}, 'second');
  });

  test('malformed JSON returns a structured 400 without running the handler', async () => {
    const app = buildApp(
      validate((payload) => ({
        name: { select: payload.body.name, against: z.string() },
      })),
    );
    const response = await app.request('/things', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"name":',
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      message: 'Invalid JSON body',
      cause: {
        code: 'api/invalid-json',
        detail: 'Request body must be valid JSON.',
      },
    });
  });

  test('retains every repeated URL-encoded form value', async () => {
    const app = new Hono().post(
      '/tags',
      validate('application/x-www-form-urlencoded', (payload) => ({
        tags: { select: payload.body.tag, against: z.array(z.string()) },
        title: { select: payload.body.title, against: z.string() },
      })),
      (c) => c.json(c.var.input),
    );
    const response = await app.request('/tags', {
      method: 'POST',
      body: new URLSearchParams([
        ['tag', 'first'],
        ['tag', 'second'],
        ['title', 'Example'],
      ]),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      tags: ['first', 'second'],
      title: 'Example',
    });
  });

  test('retains multiple files submitted under the same multipart field', async () => {
    const app = new Hono().post(
      '/upload',
      validate('multipart/form-data', (payload) => ({
        files: {
          select: payload.body.files,
          against: z.array(z.instanceof(File)),
        },
      })),
      (c) => c.json(c.var.input.files.map((file) => file.name)),
    );
    const form = new FormData();
    form.append('files', new File(['a'], 'a.txt'));
    form.append('files', new File(['b'], 'b.txt'));
    const response = await app.request('/upload', {
      method: 'POST',
      body: form,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), ['a.txt', 'b.txt']);
  });

  test('keeps query strings literal and applies defaults and async transforms per request', async () => {
    let selections = 0;
    const app = new Hono().get(
      '/items/:id',
      validate((payload) => {
        selections++;
        return {
          id: { select: payload.params.id, against: z.string() },
          name: { select: payload.query.name, against: z.string() },
          tags: { select: payload.queries.tag, against: z.array(z.string()) },
          count: {
            select: payload.query.count,
            against: z
              .string()
              .default('2')
              .transform(async (value) => Number(value)),
          },
          optional: {
            select: payload.query.optional,
            against: z.string().optional(),
          },
        };
      }),
      (c) => {
        const expected: typeof c.var.input = {
          id: c.req.param('id'),
          name: 'null',
          tags: ['null', 'other'],
          count: 2,
        };
        assert.equal(c.var.input.count, expected.count);
        assert.equal(c.var.input.optional, undefined);
        return c.json(c.var.input);
      },
    );
    assert.equal(selections, 0);
    for (const id of ['first', 'second']) {
      const response = await app.request(
        `/items/${id}?name=null&tag=null&tag=other`,
      );
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        id,
        name: 'null',
        tags: ['null', 'other'],
        count: 2,
      });
    }
    assert.equal(selections, 2);
  });

  test('parse accepts a transformed non-object schema and preserves root errors', async () => {
    const app = new Hono();
    app.onError((error, c) => {
      if (error instanceof HTTPException) {
        return c.json(
          { message: error.message, cause: error.cause },
          error.status,
        );
      }
      throw error;
    });
    const schema = z
      .union([z.literal('draft'), z.literal('published')])
      .transform(async (status) => ({ status }));
    app.post('/status', async (c) =>
      c.json(await parse(schema, await c.req.json())),
    );

    const accepted = await app.request('/status', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '"draft"',
    });
    assert.equal(accepted.status, 200);
    assert.deepEqual(await accepted.json(), { status: 'draft' });

    const rejected = await app.request('/status', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '"unknown"',
    });
    assert.equal(rejected.status, 400);
    const body = validationFailure.parse(await rejected.json());
    assert.equal(body.cause.code, 'api/validation-failed');
    assert.deepEqual(body.cause.errors, {});
    assert.equal(body.cause.formErrors.length, 1);
    assert.equal(body.cause.formErrors[0]?.code, 'invalid_union');
    assert.equal(body.cause.formErrors[0].path, '');
  });

  test('schemas observe closure changes on each request', async () => {
    let fallback = 'first';
    const app = new Hono().get(
      '/defaults',
      validate((payload) => ({
        name: {
          select: payload.query.name,
          against: z.string().default(fallback),
        },
      })),
      (c) => c.json(c.var.input),
    );

    assert.deepEqual(await (await app.request('/defaults')).json(), {
      name: 'first',
    });
    fallback = 'second';
    assert.deepEqual(await (await app.request('/defaults')).json(), {
      name: 'second',
    });
  });

  void test.each([{ name: 'alice' }, ['a', 'b'], 'text', null], (value) =>
    test(`whole-body schemas receive ${JSON.stringify(value)} unchanged`, async () => {
      const app = wholeBodyApp();
      const response = await app.request('/body', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(value),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), value);
    }),
  );

  test('a whole-body strict object schema rejects an unexpected key', async () => {
    const app = wholeBodyApp();
    const rejected = await app.request('/body', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'alice', unexpected: true }),
    });
    assert.equal(rejected.status, 400);
  });

  test('async refinements reject before the route handler runs', async () => {
    let handled = false;
    const app = new Hono().post(
      '/reserved',
      validate((payload) => ({
        name: {
          select: payload.body.name,
          against: z.string().refine(async (name) => name !== 'reserved'),
        },
      })),
      (c) => {
        handled = true;
        return c.json(c.var.input);
      },
    );
    const response = await app.request('/reserved', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'reserved' }),
    });
    assert.equal(response.status, 400);
    assert.equal(handled, false);
  });

  test('a scalar form schema rejects repeated values instead of keeping the last', async () => {
    const app = buildApp(
      validate((payload) => ({
        name: { select: payload.body.name, against: z.string() },
      })),
    );
    const response = await app.request('/things', {
      method: 'POST',
      body: new URLSearchParams([
        ['name', 'first'],
        ['name', 'second'],
      ]),
    });
    assert.equal(response.status, 400);
    const body = validationFailure.parse(await response.json());
    assert.equal(body.cause.errors.name?.[0]?.code, 'invalid_type');
  });

  test('a bracket-suffixed form field remains an array even with one value', async () => {
    const app = new Hono().post(
      '/tags',
      validate((payload) => ({
        tags: { select: payload.body['tags[]'], against: z.array(z.string()) },
      })),
      (c) => c.json(c.var.input),
    );
    const response = await app.request('/tags', {
      method: 'POST',
      body: new URLSearchParams({ 'tags[]': 'only' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { tags: ['only'] });
  });

  test('consume and the openapi alias preserve normalized media types and headers', async () => {
    const app = new Hono().post(
      '/headers',
      consume('application/json'),
      openapi('application/json', (payload) => ({
        name: { select: payload.body.name, against: z.string() },
        token: { select: payload.headers['x-token'], against: z.string() },
        missing: {
          select: payload.headers['x-missing'],
          against: z.string().optional(),
        },
      })),
      (c) => c.json(c.var.input),
    );
    const response = await app.request('/headers', {
      method: 'POST',
      headers: {
        'content-type': 'Application/JSON; charset=utf-8',
        'X-Token': 'secret',
      },
      body: JSON.stringify({ name: 'alice' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { name: 'alice', token: 'secret' });
  });

  test('parse preserves both root and nested issues from one schema', async () => {
    const schema = z
      .object({ items: z.array(z.string()) })
      .superRefine((_, c) => {
        c.addIssue({ code: 'custom', message: 'Batch rejected' });
        c.addIssue({
          code: 'custom',
          message: 'Item rejected',
          path: ['items', 0],
        });
      });
    const app = new Hono();
    app.onError((error, c) => {
      if (error instanceof HTTPException) {
        return c.json({ cause: error.cause }, error.status);
      }
      throw error;
    });
    app.post('/batch', async (c) =>
      c.json(await parse(schema, await c.req.json())),
    );
    const response = await app.request('/batch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items: ['first'] }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      cause: {
        code: 'api/validation-failed',
        detail: 'The input data is invalid',
        errors: {
          items: [
            { message: 'Item rejected', code: 'custom', path: 'items.0' },
          ],
        },
        formErrors: [{ message: 'Batch rejected', code: 'custom', path: '' }],
      },
    });
  });
});

describe('hono validator: select and against', () => {
  test('c.var.input has the parsed output type of each field', async () => {
    const app = new Hono().post(
      '/typed/:id',
      validate('application/json', (payload) => ({
        id: { select: payload.params.id, against: z.string() },
        page: { select: payload.query.page, against: z.coerce.number() },
        tags: { select: payload.queries.tag, against: z.array(z.string()) },
        token: {
          select: payload.headers['x-token'],
          against: z.string().optional(),
        },
        name: { select: payload.body.name, against: z.string() },
      })),
      (c) => {
        const page: number = c.var.input.page;
        const tags: string[] = c.var.input.tags;
        const token: string | undefined = c.var.input.token;
        // @ts-expect-error page is parsed to a number
        const text: string = c.var.input.page;
        // @ts-expect-error input has no field that the selector did not return
        const missing: unknown = c.var.input.missing;
        return c.json({
          id: c.var.input.id,
          name: c.var.input.name,
          page,
          tags,
          token,
          text,
          missing,
        });
      },
    );
    const response = await app.request('/typed/7?page=3&tag=a&tag=b', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-token': 'secret' },
      body: JSON.stringify({ name: 'alice' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      id: '7',
      name: 'alice',
      page: 3,
      tags: ['a', 'b'],
      token: 'secret',
      text: 3,
    });
  });

  test('a field that selects no value of payload is a type error', () => {
    const schema = z.string();
    const middlewares = [
      // @ts-expect-error a bare schema names no request value
      validate(() => ({ name: schema })),
      validate(() => ({
        // @ts-expect-error a field names the value it reads
        name: { against: schema },
      })),
      validate(() => ({
        name: {
          // @ts-expect-error a text is no value of payload
          select: 'name',
          against: schema,
        },
      })),
      validate(() => ({
        // @ts-expect-error undefined reads nothing
        name: { select: undefined, against: schema },
      })),
      validate(() => ({
        name: {
          // @ts-expect-error an object written by hand is no value of payload
          select: { source: 'query', name: 'name' },
          against: schema,
        },
      })),
      validate((payload) => ({
        name: {
          // @ts-expect-error only the body is selected whole
          select: payload.query,
          against: schema,
        },
      })),
      validate((payload) => ({
        // @ts-expect-error a field under the key __proto__ would be the prototype of the fields
        ['__proto__']: { select: payload.query.name, against: schema },
      })),
      // @ts-expect-error a selector returns its fields
      validate(() => undefined),
      // @ts-expect-error a list is no object of fields
      validate((payload) => [{ select: payload.query.name, against: schema }]),
      // @ts-expect-error a number is no object of fields
      validate(() => 5),
    ];

    assert.equal(middlewares.length, 10);
  });

  test('a source of payload is no function, so a field builder call of 0.53.15 to 0.53.45 is a type error', () => {
    const schema = z.string();

    const middleware = validate((payload) => {
      // @ts-expect-error a source is read by a name, not called
      payload.params('name', schema);
      // @ts-expect-error a source is read by a name, not called
      payload.query('name', schema);
      // @ts-expect-error a source is read by a name, not called
      payload.queries('name', schema);
      // @ts-expect-error a source is read by a name, not called
      payload.headers('name', schema);
      // @ts-expect-error a source is read by a name, not called
      payload.body('name', schema);
      // @ts-expect-error the body is selected, not called
      payload.body(schema);
      return {};
    });

    assert.equal(typeof middleware, 'function');
  });

  test('a name that every object has is selected like any other name', async () => {
    const app = new Hono().post(
      '/builders',
      validate((payload) => ({
        constructor: {
          select: payload.body.constructor,
          against: z.string(),
        },
        valueOf: { select: payload.body['valueOf'], against: z.string() },
        toLocaleString: {
          select: payload.body.toLocaleString,
          against: z.string(),
        },
        toString: { select: payload.query.toString, against: z.string() },
        propertyIsEnumerable: {
          select: payload.query.propertyIsEnumerable,
          against: z.string(),
        },
        isPrototypeOf: {
          select: payload.queries.isPrototypeOf,
          against: z.array(z.string()),
        },
        hasOwnProperty: {
          select: payload.headers.hasOwnProperty,
          against: z.string(),
        },
      })),
      (c) => c.json(c.var.input),
    );

    const response = await app.request(
      '/builders?toString=query&propertyIsEnumerable=flag&isPrototypeOf=a&isPrototypeOf=b',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          hasOwnProperty: 'header',
        },
        body: JSON.stringify({
          constructor: 'ACME',
          valueOf: 'body',
          toLocaleString: 'local',
        }),
      },
    );

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      constructor: 'ACME',
      valueOf: 'body',
      toLocaleString: 'local',
      toString: 'query',
      propertyIsEnumerable: 'flag',
      isPrototypeOf: ['a', 'b'],
      hasOwnProperty: 'header',
    });
  });

  void test.each(
    ['constructor', 'toString', 'hasOwnProperty', '__proto__'],
    (name) =>
      test(`an optional body field named ${name} is its value when the request sends it, and absent when the request leaves it out`, async () => {
        const app = new Hono().post(
          '/builders',
          validate((payload) => ({
            value: {
              select: payload.body[name],
              against: z.string().optional(),
            },
          })),
          (c) => c.json(c.var.input),
        );
        const post = (body: string) =>
          app.request('/builders', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
          });

        // Written as text: an object literal with the key __proto__ sets a prototype.
        const sent = await post(`{ ${JSON.stringify(name)}: "sent" }`);
        const left = await post('{}');

        assert.equal(sent.status, 200);
        assert.deepEqual(await sent.json(), { value: 'sent' });
        assert.equal(left.status, 200);
        assert.deepEqual(await left.json(), {});
      }),
  );

  test('a field that selects no value of payload reads nothing, so its schema refuses the request', async () => {
    const app = buildApp(
      validate(() => ({
        name: {
          // @ts-expect-error a text is no value of payload
          select: 'name',
          against: z.string(),
        },
      })),
    );

    const response = await app.request('/things?name=alice');

    assert.equal(response.status, 400);
    const body = validationFailure.parse(await response.json());
    assert.equal(body.cause.errors.name?.[0]?.code, 'invalid_type');
  });

  test('a field under a computed key __proto__ has no schema of its own, so no request parses', async () => {
    const app = buildApp(
      validate((payload) => ({
        // @ts-expect-error a field under the key __proto__ would be the prototype of the fields
        ['__proto__']: {
          select: payload.query.name,
          against: z.string().optional(),
        },
      })),
    );

    const response = await app.request('/things?name=alice');

    assert.equal(response.status, 400);
  });

  test('the fields of a selector are its own: one that its prototype holds is not read', async () => {
    const app = new Hono().get(
      '/things',
      validate((payload) => ({
        // @ts-expect-error a field under the key __proto__ would be the prototype of the fields
        __proto__: { select: payload.query.name, against: z.string() },
      })),
      (c) => c.json(c.var.input),
    );

    const response = await app.request('/things?name=alice');

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {});
  });

  test('a header field reads its header in any case', async () => {
    const app = new Hono().get(
      '/token',
      validate((payload) => ({
        token: { select: payload.headers['X-Token'], against: z.string() },
      })),
      (c) => c.json(c.var.input),
    );
    const response = await app.request('/token', {
      headers: { 'x-token': 'secret' },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { token: 'secret' });
  });

  test('one schema shared by two fields reads each field its own value', async () => {
    const text = z.string();
    const app = new Hono().get(
      '/pair',
      validate((payload) => ({
        first: { select: payload.query.first, against: text },
        second: { select: payload.query.second, against: text },
      })),
      (c) => c.json(c.var.input),
    );
    const response = await app.request('/pair?first=a&second=b');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { first: 'a', second: 'b' });
  });
});
