import { test } from '@zukhruf/parameterized-test';
import { Hono, type TypedResponse } from 'hono';
import { type InferResponseType, hc } from 'hono/client';
import { contextStorage } from 'hono/context-storage';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Equal } from 'hono/utils/types';
import assert from 'node:assert/strict';

import { createOutput, output } from '@sdk-it/hono/runtime';

type Output = ReturnType<typeof createOutput>;
type Sent<Body> = Response & TypedResponse<Body, ContentfulStatusCode, 'body'>;

const csv = { 'Content-Type': 'text/csv' };
const invoice = { id: 'inv_1', paidAt: new Date(0) };

async function respond(handler: (output: Output) => Response) {
  const app = new Hono();
  app.get('/', (c) => handler(createOutput(() => c)));
  const response = await app.request('/');
  return {
    status: response.status,
    contentType: response.headers.get('content-type'),
    location: response.headers.get('location'),
    body: await response.text(),
  };
}

const helpers: readonly {
  name: string;
  status: number;
  json: (output: Output) => Sent<unknown>;
  text: (output: Output) => Sent<string>;
  nothing: (output: Output) => Sent<null>;
}[] = [
  {
    name: 'ok',
    status: 200,
    json: (o) => o.ok(invoice),
    text: (o) => o.ok('a,b', csv),
    nothing: (o) => o.ok(undefined),
  },
  {
    name: 'accepted',
    status: 202,
    json: (o) => o.accepted(invoice),
    text: (o) => o.accepted('a,b', csv),
    nothing: (o) => o.accepted(undefined),
  },
  {
    name: 'badRequest',
    status: 400,
    json: (o) => o.badRequest(invoice),
    text: (o) => o.badRequest('a,b', csv),
    nothing: (o) => o.badRequest(undefined),
  },
  {
    name: 'unauthorized',
    status: 401,
    json: (o) => o.unauthorized(invoice),
    text: (o) => o.unauthorized('a,b', csv),
    nothing: (o) => o.unauthorized(undefined),
  },
  {
    name: 'forbidden',
    status: 403,
    json: (o) => o.forbidden(invoice),
    text: (o) => o.forbidden('a,b', csv),
    nothing: (o) => o.forbidden(undefined),
  },
  {
    name: 'notFound',
    status: 404,
    json: (o) => o.notFound(invoice),
    text: (o) => o.notFound('a,b', csv),
    nothing: (o) => o.notFound(undefined),
  },
  {
    name: 'conflict',
    status: 409,
    json: (o) => o.conflict(invoice),
    text: (o) => o.conflict('a,b', csv),
    nothing: (o) => o.conflict(undefined),
  },
  {
    name: 'unprocessableEntity',
    status: 422,
    json: (o) => o.unprocessableEntity(invoice),
    text: (o) => o.unprocessableEntity('a,b', csv),
    nothing: (o) => o.unprocessableEntity(undefined),
  },
  {
    name: 'internalServerError',
    status: 500,
    json: (o) => o.internalServerError(invoice),
    text: (o) => o.internalServerError('a,b', csv),
    nothing: (o) => o.internalServerError(undefined),
  },
  {
    name: 'notImplemented',
    status: 501,
    json: (o) => o.notImplemented(invoice),
    text: (o) => o.notImplemented('a,b', csv),
    nothing: (o) => o.notImplemented(undefined),
  },
  {
    name: 'serviceUnavailable',
    status: 503,
    json: (o) => o.serviceUnavailable(invoice),
    text: (o) => o.serviceUnavailable('a,b', csv),
    nothing: (o) => o.serviceUnavailable(undefined),
  },
  {
    name: 'created with a location',
    status: 201,
    json: (o) => o.created('/invoices/inv_1', invoice),
    text: (o) => o.created('/invoices/inv_1', 'a,b', csv),
    nothing: (o) => o.created('/invoices/inv_1', undefined),
  },
];

void test.each(helpers, ({ name, status, json }) =>
  test(`${name} sends an object as JSON with status ${status}`, async () => {
    const sent = await respond(json);

    assert.equal(sent.status, status);
    assert.equal(sent.contentType, 'application/json');
    assert.equal(
      sent.body,
      '{"id":"inv_1","paidAt":"1970-01-01T00:00:00.000Z"}',
    );
  }),
);

void test.each(helpers, ({ name, status, text }) =>
  test(`${name} sends a string as it is under a content type that is not JSON`, async () => {
    const sent = await respond(text);

    assert.equal(sent.status, status);
    assert.equal(sent.contentType, 'text/csv');
    assert.equal(sent.body, 'a,b');
  }),
);

void test.each(helpers, ({ name, status, nothing }) =>
  test(`${name} sends undefined as an empty body with no content type`, async () => {
    const sent = await respond(nothing);

    assert.equal(sent.status, status);
    assert.equal(sent.contentType, null);
    assert.equal(sent.body, '');
  }),
);

test('created sets the location when its first argument is a string', async () => {
  const sent = await respond((o) => o.created('/invoices/inv_1', invoice));

  assert.equal(sent.location, '/invoices/inv_1');
});

test('created sends its first argument when it is not a string', async () => {
  const sent = await respond((o) => o.created({ id: 'inv_1' }, undefined));

  assert.deepEqual(sent, {
    status: 201,
    contentType: 'application/json',
    location: null,
    body: '{"id":"inv_1"}',
  });
});

test('a string is sent with quotes as JSON by default, and bare as text/csv', async () => {
  const byDefault = await respond((o) => o.ok('paid'));
  const asCsv = await respond((o) => o.ok('paid', csv));

  assert.equal(byDefault.contentType, 'application/json');
  assert.equal(byDefault.body, '"paid"');
  assert.equal(asCsv.contentType, 'text/csv');
  assert.equal(asCsv.body, 'paid');
});

test('a stream is sent as its bytes under a content type that is not JSON', async () => {
  const sent = await respond((o) =>
    o.ok(new Blob(['{"row":1}\n']).stream(), {
      'Content-Type': 'application/x-ndjson',
    }),
  );

  assert.equal(sent.contentType, 'application/x-ndjson');
  assert.equal(sent.body, '{"row":1}\n');
});

test('nocontent sends status 204 and no body', async () => {
  const sent = await respond((o) => o.nocontent());

  assert.deepEqual(sent, {
    status: 204,
    contentType: null,
    location: null,
    body: '',
  });
});

test('redirect sends the location with status 302', async () => {
  const sent = await respond((o) => o.redirect(new URL('http://localhost/in')));

  assert.equal(sent.status, 302);
  assert.equal(sent.location, 'http://localhost/in');
  assert.equal(sent.body, '');
});

test('attachment sends the bytes under their media type', async () => {
  const sent = await respond((o) =>
    o.attachment(new TextEncoder().encode('a,b'), 'report.csv', 'text/csv'),
  );

  assert.equal(sent.status, 200);
  assert.equal(sent.contentType, 'text/csv');
  assert.equal(sent.body, 'a,b');
});

test('output answers with the context of the current request', async () => {
  const app = new Hono();
  app.use(contextStorage());
  app.get('/', () => output.ok({ id: 'inv_1' }));

  const response = await app.request('/');

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: 'inv_1' });
});

test('an Error is sent without its message, so the type of an object body is unknown', async () => {
  const failure = (o: Output) => o.internalServerError(new Error('late'));
  const stored = (o: Output) => o.created({ id: 'inv_1' }, 'unsent');

  const sent = await respond(failure);

  const typedUnknown: [
    Equal<ReturnType<typeof failure>['_data'], unknown>,
    Equal<ReturnType<typeof stored>['_data'], unknown>,
  ] = [true, true];
  assert.equal(sent.body, '{}');
  assert.deepEqual(typedUnknown, [true, true]);
});

test('hc infers string for a string body and null for an empty one', () => {
  const status: 'paid' | 'open' = 'paid';
  const app = new Hono()
    .get('/export', () => output.ok('a,b', csv))
    .get('/status', () => output.ok(status))
    .get('/missing', () => output.notFound(null))
    .get('/created', () => output.created('/invoices/inv_1', 'a,b', csv));
  const client = hc<typeof app>('http://localhost');

  const inferred: [
    Equal<InferResponseType<typeof client.export.$get>, string>,
    Equal<InferResponseType<typeof client.status.$get>, string>,
    Equal<InferResponseType<typeof client.missing.$get>, null>,
    Equal<InferResponseType<typeof client.created.$get>, string>,
  ] = [true, true, true, true];

  assert.deepEqual(inferred, [true, true, true, true]);
});
