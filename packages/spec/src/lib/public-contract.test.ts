import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SchemaObject } from 'openapi3-ts/oas31';

import { forEachOperation, toIR } from '@sdk-it/spec';

function paginationFor(properties: Record<string, SchemaObject>) {
  const ir = toIR({
    spec: {
      openapi: '3.1.0',
      info: { title: 'Pagination field ranking', version: '1.0.0' },
      paths: {
        '/widgets': {
          get: {
            operationId: 'listWidgets',
            parameters: [
              {
                in: 'query',
                name: 'offset',
                schema: { type: 'integer' },
              },
              {
                in: 'query',
                name: 'limit',
                schema: { type: 'integer' },
              },
            ],
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        ...properties,
                        hasMore: { type: 'boolean' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });

  const [operation] = forEachOperation(ir, (_entry, value) => value);
  return operation['x-pagination'];
}

test('toIR emits deterministic identifier-safe tags for reserved and verb-derived routes', () => {
  const ir = toIR({
    spec: {
      openapi: '3.1.0',
      info: { title: 'Identifier-safe tags', version: '1.0.0' },
      paths: {
        '/api/v1/public': {
          get: {
            operationId: 'listPublic',
            responses: { '200': { description: 'OK' } },
          },
        },
        '/v1/{id}': {
          delete: {
            operationId: 'delete',
            responses: { '204': { description: 'Deleted' } },
          },
        },
        '/permissions/check': {
          get: {
            operationId: 'verifyPermissions',
            responses: { '200': { description: 'OK' } },
          },
        },
      },
    },
  });

  assert.deepEqual(
    forEachOperation(ir, (entry, operation) => ({
      path: entry.path,
      operationId: operation.operationId,
      tag: entry.tag,
      group: operation['x-fn-group'],
    })),
    [
      {
        path: '/api/v1/public',
        operationId: 'listPublic',
        tag: 'public_',
        group: 'public_',
      },
      {
        path: '/v1/{id}',
        operationId: 'delete',
        tag: 'delete_',
        group: 'delete_',
      },
      {
        path: '/permissions/check',
        operationId: 'verifyPermissions',
        tag: 'check_',
        group: 'check_',
      },
    ],
  );
});

test('toIR selects a top-tier pagination item field from a compound property name', () => {
  const ir = toIR({
    spec: {
      openapi: '3.1.0',
      info: { title: 'Pagination field ranking', version: '1.0.0' },
      paths: {
        '/widgets': {
          get: {
            operationId: 'listWidgets',
            parameters: [
              {
                in: 'query',
                name: 'offset',
                schema: { type: 'integer' },
              },
              {
                in: 'query',
                name: 'limit',
                schema: { type: 'integer' },
              },
            ],
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        zeta_errors: {
                          type: 'array',
                          items: { type: 'string' },
                        },
                        epsilon_items: {
                          type: 'array',
                          items: { type: 'string' },
                        },
                        hasMore: { type: 'boolean' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });

  const [operation] = forEachOperation(ir, (_entry, value) => value);
  assert.deepEqual(operation['x-pagination'], {
    type: 'offset',
    offsetParamName: 'offset',
    offsetKeyword: 'offset',
    limitParamName: 'limit',
    limitKeyword: 'limit',
    items: 'epsilon_items',
    hasMore: 'hasMore',
    statusCode: 200,
  });
});

test('toIR prefers a normal plural pagination field over configuration metadata', () => {
  const pagination = paginationFor({
    configurations: { type: 'array', items: { type: 'string' } },
    userActions: { type: 'array', items: { type: 'string' } },
    widget: { type: 'array', items: { type: 'string' } },
  });

  assert.equal(pagination?.items, 'userActions');
});

test('toIR keeps the first pagination fallback ahead of compound metadata arrays', () => {
  const pagination = paginationFor({
    alphaList: { type: 'array', items: { type: 'string' } },
    beta_links: { type: 'array', items: { type: 'string' } },
    gamma_series: { type: 'array', items: { type: 'string' } },
  });

  assert.equal(pagination?.items, 'alphaList');
});

test('toIR rejects circular allOf inheritance with an actionable domain error', () => {
  assert.throws(
    () =>
      toIR({
        spec: {
          openapi: '3.1.0',
          info: { title: 'Circular inheritance', version: '1.0.0' },
          components: {
            schemas: {
              A: {
                allOf: [
                  { $ref: '#/components/schemas/B' },
                  {
                    type: 'object',
                    properties: { nameA: { type: 'string' } },
                  },
                ],
              },
              B: {
                allOf: [
                  { $ref: '#/components/schemas/A' },
                  {
                    type: 'object',
                    properties: { nameB: { type: 'string' } },
                  },
                ],
              },
            },
          },
          paths: {},
        },
      }),
    {
      name: 'Error',
      message:
        'Circular allOf reference detected: #/components/schemas/B -> #/components/schemas/A -> #/components/schemas/B',
    },
  );
});
