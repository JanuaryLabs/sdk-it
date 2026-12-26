import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReferenceObject, ResponseObject } from 'openapi3-ts/oas31';

import { followRef, isRef } from '@sdk-it/core';
import { normalizeResponses, processDocument } from '@sdk-it/spec';

function responseAt(
  responses: Record<string, ResponseObject | ReferenceObject> | undefined,
  status: string,
) {
  const response = responses?.[status];
  assert.ok(response);
  assert.ok(!isRef(response));
  return response;
}

test('response media types receive independent component schemas', async () => {
  const { spec } = await processDocument({
    spec: {
      openapi: '3.1.0',
      info: { title: 'Responses', version: '1.0.0' },
      paths: {
        '/events': {
          get: {
            operationId: 'getEvents',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: { items: { type: 'array', items: {} } },
                    },
                  },
                  'text/event-stream': { schema: { type: 'string' } },
                },
              },
            },
          },
        },
      },
    },
    plugins: [normalizeResponses()],
  });

  const response = responseAt(spec.paths['/events']?.get?.responses, '200');
  const jsonSchema = response.content?.['application/json']?.schema;
  const eventSchema = response.content?.['text/event-stream']?.schema;
  assert.ok(isRef(jsonSchema));
  assert.ok(isRef(eventSchema));
  assert.notStrictEqual(jsonSchema.$ref, eventSchema.$ref);
  assert.deepStrictEqual(followRef(spec, jsonSchema.$ref).properties, {
    items: { type: 'array', items: {} },
  });
  assert.strictEqual(followRef(spec, eventSchema.$ref).type, 'string');
  assert.strictEqual(response['x-body'], 'json');
});

test('success response ranges and default responses are preserved', async () => {
  const { spec, diagnostics } = await processDocument({
    spec: {
      openapi: '3.1.0',
      info: { title: 'Responses', version: '1.0.0' },
      paths: {
        '/jobs': {
          get: {
            operationId: 'getJobs',
            responses: {
              '2XX': { description: 'Any successful response' },
              default: { description: 'Unexpected response' },
            },
          },
        },
      },
    },
    plugins: [normalizeResponses()],
  });

  const responses = spec.paths['/jobs']?.get?.responses ?? {};
  assert.deepStrictEqual(Object.keys(responses), ['2XX', 'default']);
  assert.strictEqual(diagnostics.length, 0);
});

test('flattenErrorResponses normalizes error payloads through the plugin options', async () => {
  const { spec } = await processDocument({
    spec: {
      openapi: '3.1.0',
      info: { title: 'Responses', version: '1.0.0' },
      paths: {
        '/jobs': {
          post: {
            operationId: 'createJob',
            responses: {
              '201': { description: 'Created' },
              '400': {
                description: 'Invalid job',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: { message: { type: 'string' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    responses: { flattenErrorResponses: true },
    plugins: [normalizeResponses()],
  });

  const response = responseAt(spec.paths['/jobs']?.post?.responses, '400');
  const schemaRef = response.content?.['application/json']?.schema;
  assert.ok(isRef(schemaRef));
  assert.deepStrictEqual(followRef(spec, schemaRef.$ref), {
    type: 'object',
    properties: { message: { type: 'string' } },
    'x-responsebody': true,
    'x-response-group': 'createJob',
  });
});
