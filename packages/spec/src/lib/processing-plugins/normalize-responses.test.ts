import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ResponseObject } from 'openapi3-ts/oas31';

import {
  type ProcessingDocument,
  normalizeResponses,
  processDocument,
} from '@sdk-it/spec';

function schemaForRef(spec: ProcessingDocument, ref: string | undefined) {
  assert.ok(ref);
  const name = ref.split('/').at(-1);
  assert.ok(name);
  const schema = spec.components.schemas[name];
  assert.ok(schema && !('$ref' in schema));
  return schema;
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

  const response: ResponseObject =
    spec.paths['/events']?.get?.responses?.['200'];
  const jsonSchema = response.content?.['application/json']?.schema;
  const eventSchema = response.content?.['text/event-stream']?.schema;
  assert.ok(jsonSchema && '$ref' in jsonSchema);
  assert.ok(eventSchema && '$ref' in eventSchema);
  assert.notStrictEqual(jsonSchema.$ref, eventSchema.$ref);
  assert.deepStrictEqual(schemaForRef(spec, jsonSchema.$ref).properties, {
    items: { type: 'array', items: {} },
  });
  assert.deepStrictEqual(schemaForRef(spec, eventSchema.$ref).type, 'string');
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

  const response: ResponseObject =
    spec.paths['/jobs']?.post?.responses?.['400'];
  const schemaRef = response.content?.['application/json']?.schema;
  assert.ok(schemaRef && '$ref' in schemaRef);
  assert.deepStrictEqual(schemaForRef(spec, schemaRef.$ref), {
    type: 'object',
    properties: { message: { type: 'string' } },
    'x-responsebody': true,
    'x-response-group': 'createJob',
  });
});
