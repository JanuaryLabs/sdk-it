import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';

import {
  Paths,
  type ResponseItem,
  ZodEvaluator,
  valueAtPointer,
} from '@sdk-it/core';

/** The 401 body that a route sending `responses` documents, and the shared components. */
async function documented(...responses: ResponseItem[]) {
  using evaluator = new ZodEvaluator({ conditions: [] });
  const paths = new Paths({ evaluator });
  paths.addPath('readThing', '/things', 'get', undefined, [], responses, {});
  const body = valueAtPointer(await paths.getPaths(), [
    '/things',
    'get',
    'responses',
    '401',
    'content',
    'application/json',
    'schema',
  ]);
  return { body, components: paths.getSharedSchemas() };
}

const json = {
  statusCode: '401',
  contentType: 'application/json',
  headers: [],
};

test('a body that a middleware sends through its component and the handler sends inline is documented once, as the reference', async () => {
  const { body, components } = await documented(
    {
      ...json,
      middlewareName: 'signedIn',
      schema: { type: 'object', properties: { error: { type: 'string' } } },
    },
    {
      ...json,
      schema: { properties: { error: { type: 'string' } }, type: 'object' },
    },
  );

  assert.deepStrictEqual(body, {
    $ref: '#/components/schemas/signedIn401_application_json',
  });
  assert.deepStrictEqual(components, {
    signedIn401_application_json: {
      type: 'object',
      properties: { error: { type: 'string' } },
    },
  });
});

test('a reference takes the place of the inline copy of its target that came before it, and the other bodies stay', async () => {
  const { body } = await documented(
    { ...json, schema: { type: 'string' } },
    { ...json, schema: { type: 'number' } },
    { ...json, middlewareName: 'signedIn', schema: { type: 'string' } },
  );

  assert.deepStrictEqual(body, {
    oneOf: [
      { type: 'number' },
      { $ref: '#/components/schemas/signedIn401_application_json' },
    ],
  });
});

test('a reference to a component that is itself a reference is one body with an inline copy of the schema at the end of the chain', async () => {
  const signedIn = {
    $ref: '#/components/schemas/signedIn401_application_json',
  };
  const { body } = await documented(
    { ...json, middlewareName: 'signedIn', schema: { type: 'string' } },
    { ...json, middlewareName: 'member', schema: signedIn },
    { ...json, schema: { type: 'string' } },
  );

  assert.deepStrictEqual(body, {
    $ref: '#/components/schemas/member401_application_json',
  });
});

test('a reference with keywords beside it is another body than an inline copy of its target, since those keywords apply too', async () => {
  const shortCode = {
    $ref: '#/components/schemas/signedIn403_application_json',
    minLength: 4,
  };
  const { body } = await documented(
    {
      ...json,
      statusCode: '403',
      middlewareName: 'signedIn',
      schema: { type: 'string' },
    },
    { ...json, schema: shortCode },
    { ...json, schema: { type: 'string' } },
  );

  assert.deepStrictEqual(body, { oneOf: [shortCode, { type: 'string' }] });
});

test('components that refer to each other in a cycle fail beside another body, naming each reference of the cycle', async () => {
  const signedIn = '#/components/schemas/signedIn401_application_json';
  const member = '#/components/schemas/member401_application_json';

  await assert.rejects(
    documented(
      { ...json, middlewareName: 'signedIn', schema: { $ref: member } },
      { ...json, middlewareName: 'member', schema: { $ref: signedIn } },
      { ...json, schema: { type: 'string' } },
    ),
    (error: Error) => {
      assert.ok(
        error.message.startsWith(
          `Circular $ref ${signedIn} -> ${member} -> ${signedIn}:`,
        ),
        error.message,
      );
      return true;
    },
  );
});

void test.each(
  [
    {
      middlewareName: 'signedIn',
      contentType: 'application/problem+json',
      key: 'signedIn401_application_problem_json',
    },
    {
      middlewareName: '$auth',
      contentType: 'application/json',
      key: '_auth401_application_json',
    },
    {
      middlewareName: 'vérifié',
      contentType: 'application/json',
      key: 'v_rifi_401_application_json',
    },
    {
      middlewareName: 'signed%In',
      contentType: 'application/json',
      key: 'signed_In401_application_json',
    },
    {
      middlewareName: '',
      contentType: 'application/json',
      key: '401_application_json',
    },
  ],
  ({ middlewareName, contentType, key }) =>
    test(`the ${contentType} body of the middleware "${middlewareName}" is the component ${key}, which its route refers to`, async () => {
      using evaluator = new ZodEvaluator({ conditions: [] });
      const paths = new Paths({ evaluator });
      const sent: ResponseItem = {
        ...json,
        contentType,
        schema: { type: 'string' },
      };
      paths.addPath(
        'readThing',
        '/things',
        'get',
        undefined,
        [],
        [{ ...sent, middlewareName }, sent],
        {},
      );

      const documentedPaths = await paths.getPaths();
      assert.deepStrictEqual(
        valueAtPointer(documentedPaths, [
          '/things',
          'get',
          'responses',
          '401',
          'content',
        ]),
        {
          [contentType]: { schema: { $ref: `#/components/schemas/${key}` } },
        },
      );
      assert.deepStrictEqual(paths.getSharedSchemas(), {
        [key]: { type: 'string' },
      });
    }),
);

test('two middlewares whose responses get one component key fail, naming both', async () => {
  await assert.rejects(
    documented(
      { ...json, middlewareName: '$auth', schema: { type: 'string' } },
      { ...json, middlewareName: '_auth', schema: { type: 'string' } },
    ),
    {
      message:
        'Two responses share the component key "_auth401_application_json": the 401 application/json response of the middleware "$auth" and the 401 application/json response of the middleware "_auth". A component key holds only a-z, A-Z, 0-9, ".", "_" and "-", and "_" stands for any other character; rename a middleware or change a media type.',
    },
  );
});

test('two media types of one middleware that get one component key fail, naming both', async () => {
  await assert.rejects(
    documented(
      {
        ...json,
        contentType: 'application/problem+json',
        middlewareName: 'signedIn',
        schema: { type: 'string' },
      },
      {
        ...json,
        contentType: 'application/problem_json',
        middlewareName: 'signedIn',
        schema: { type: 'string' },
      },
    ),
    {
      message:
        'Two responses share the component key "signedIn401_application_problem_json": the 401 application/problem+json response of the middleware "signedIn" and the 401 application/problem_json response of the middleware "signedIn". A component key holds only a-z, A-Z, 0-9, ".", "_" and "-", and "_" stands for any other character; rename a middleware or change a media type.',
    },
  );
});

test('a component holds each different body that its middleware sends', async () => {
  const { body, components } = await documented(
    { ...json, middlewareName: 'signedIn', schema: { type: 'string' } },
    { ...json, middlewareName: 'signedIn', schema: { type: 'number' } },
  );

  assert.deepStrictEqual(body, {
    $ref: '#/components/schemas/signedIn401_application_json',
  });
  assert.deepStrictEqual(components, {
    signedIn401_application_json: {
      oneOf: [{ type: 'string' }, { type: 'number' }],
    },
  });
});

test('a body that joins a union leaves the description of the union in place', async () => {
  const { body } = await documented(
    {
      ...json,
      schema: {
        description: 'Why the request is refused',
        oneOf: [{ type: 'string' }, { type: 'number' }],
      },
    },
    { ...json, schema: { type: 'boolean' } },
  );

  assert.deepStrictEqual(body, {
    description: 'Why the request is refused',
    oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }],
  });
});

test('a reference beside an inline schema that is not its target is two bodies', async () => {
  const { body } = await documented(
    { ...json, middlewareName: 'signedIn', schema: { type: 'string' } },
    { ...json, schema: { type: 'number' } },
  );

  assert.deepStrictEqual(body, {
    oneOf: [
      { $ref: '#/components/schemas/signedIn401_application_json' },
      { type: 'number' },
    ],
  });
});
