import { describe, test } from '@zukhruf/parameterized-test';
import { Hono, type MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { Equal } from 'hono/utils/types';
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
      name: payload.body('name', z.string().default(fallback())),
    })),
    (c) => c.json(c.var.input),
  );
  app.post(
    '/whole',
    validate((payload) => ({
      body: payload.body(z.unknown()),
    })),
    (c) => c.json(c.var.input),
  );
  return app;
}

function wholeBodyApp() {
  return new Hono().post(
    '/body',
    validate('application/json', (payload) => ({
      body: payload.body(
        z.union([
          z.strictObject({ name: z.string() }),
          z.array(z.string()),
          z.string(),
          z.null(),
        ]),
      ),
    })),
    (c) => c.json(c.var.input.body),
  );
}

describe('hono validator: body validation', () => {
  test('missing required field returns 400 with field error entry', async () => {
    const middleware = validate((payload) => ({
      name: payload.body('name', z.string()),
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
      name: payload.body('name', z.string()),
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
      age: payload.body('age', z.number()),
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
      sort: payload.body('sort', z.enum(['asc', 'desc'])),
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
      profile: payload.body('profile', z.object({ email: z.string() })),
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
      name: payload.body('name', z.string()),
      age: payload.body('age', z.number()),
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
      name: payload.body('name', z.string()),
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
      q: payload.query('q', z.string()),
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
      validate((payload) => ({ q: payload.query('q', z.string()) })),
    );

    const res = await app.request('/things?q=hi', {
      headers: { 'content-type': '' },
    });

    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  });

  test('unsupported content-type returns 415 when expected type set', async () => {
    const middleware = validate('application/json', (payload) => ({
      name: payload.body('name', z.string()),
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
      name: payload.body('name', z.string()),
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
      name: payload.body('name', z.string()),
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
        name: payload.body('name', z.string()),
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
        tags: payload.body('tag', z.array(z.string())),
        title: payload.body('title', z.string()),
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
        files: payload.body('files', z.array(z.instanceof(File))),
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
          id: payload.params('id', z.string()),
          name: payload.query('name', z.string()),
          tags: payload.queries('tag', z.array(z.string())),
          count: payload.query(
            'count',
            z
              .string()
              .default('2')
              .transform(async (value) => Number(value)),
          ),
          optional: payload.query('optional', z.string().optional()),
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
        name: payload.query('name', z.string().default(fallback)),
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
        name: payload.body(
          'name',
          z.string().refine(async (name) => name !== 'reserved'),
        ),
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
        name: payload.body('name', z.string()),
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
        tags: payload.body('tags[]', z.array(z.string())),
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
        name: payload.body('name', z.string()),
        token: payload.headers('x-token', z.string()),
        missing: payload.headers('x-missing', z.string().optional()),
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

describe('hono validator: field builder', () => {
  test('c.var.input has the parsed output type of each field', async () => {
    const app = new Hono().post(
      '/typed/:id',
      validate('application/json', (payload) => ({
        id: payload.params('id', z.string()),
        page: payload.query('page', z.coerce.number()),
        tags: payload.queries('tag', z.array(z.string())),
        token: payload.headers('x-token', z.string().optional()),
        name: payload.body('name', z.string()),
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

  test('a field reads a request value only through payload', () => {
    // @ts-expect-error a bare schema names no request value
    const middleware = validate(() => ({ name: z.string() }));
    assert.equal(typeof middleware, 'function');
  });

  test('a field has no zod method, so a refinement goes inside its schema', async () => {
    const app = buildApp(
      validate((payload) => {
        const name = payload.query('name', z.string().describe('A name'));
        const sharesOnlyTheParseContract: [
          Equal<
            Extract<keyof typeof name, keyof z.ZodString>,
            '_zod' | '~standard'
          >,
        ] = [true];
        assert.deepEqual(sharesOnlyTheParseContract, [true]);
        return { name };
      }),
    );

    const response = await app.request('/things?name=alice');

    assert.equal(response.status, 200);
  });

  test('a header field reads its header in any case', async () => {
    const app = new Hono().get(
      '/token',
      validate((payload) => ({
        token: payload.headers('X-Token', z.string()),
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
        first: payload.query('first', text),
        second: payload.query('second', text),
      })),
      (c) => c.json(c.var.input),
    );
    const response = await app.request('/pair?first=a&second=b');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { first: 'a', second: 'b' });
  });
});
