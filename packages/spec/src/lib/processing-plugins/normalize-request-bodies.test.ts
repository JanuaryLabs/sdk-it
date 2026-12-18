import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  type ProcessingDocument,
  normalizeRequestBodies,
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

test('request body media types receive independent component schemas', async () => {
  const { spec } = await processDocument({
    spec: {
      openapi: '3.1.0',
      info: { title: 'Requests', version: '1.0.0' },
      paths: {
        '/documents': {
          post: {
            operationId: 'createDocument',
            parameters: [],
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { jsonValue: { type: 'string' } },
                  },
                },
                'application/xml': {
                  schema: {
                    type: 'object',
                    properties: { xmlValue: { type: 'string' } },
                  },
                },
              },
            },
            responses: {},
          },
        },
      },
    },
    plugins: [normalizeRequestBodies()],
  });

  const content = spec.paths['/documents']?.post?.requestBody;
  assert.ok(content && !('$ref' in content));
  const jsonSchema = content.content['application/json']?.schema;
  const xmlSchema = content.content['application/xml']?.schema;
  assert.ok(jsonSchema && '$ref' in jsonSchema);
  assert.ok(xmlSchema && '$ref' in xmlSchema);
  assert.notStrictEqual(jsonSchema.$ref, xmlSchema.$ref);
  assert.deepStrictEqual(schemaForRef(spec, jsonSchema.$ref).properties, {
    jsonValue: { type: 'string' },
  });
  assert.deepStrictEqual(schemaForRef(spec, xmlSchema.$ref).properties, {
    xmlValue: { type: 'string' },
  });
});

test('referenced request bodies are isolated per operation', async () => {
  const { spec } = await processDocument({
    spec: {
      openapi: '3.1.0',
      info: { title: 'Requests', version: '1.0.0' },
      components: {
        requestBodies: {
          SharedBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { value: { type: 'string' } },
                },
              },
            },
          },
        },
      },
      paths: {
        '/first': {
          post: {
            operationId: 'createFirst',
            parameters: [
              { in: 'query', name: 'first', schema: { type: 'string' } },
            ],
            requestBody: { $ref: '#/components/requestBodies/SharedBody' },
            responses: {},
          },
        },
        '/second': {
          post: {
            operationId: 'createSecond',
            parameters: [
              { in: 'query', name: 'second', schema: { type: 'string' } },
            ],
            requestBody: { $ref: '#/components/requestBodies/SharedBody' },
            responses: {},
          },
        },
      },
    },
    plugins: [normalizeRequestBodies()],
  });

  const firstBody = spec.paths['/first']?.post?.requestBody;
  const secondBody = spec.paths['/second']?.post?.requestBody;
  assert.ok(firstBody && !('$ref' in firstBody));
  assert.ok(secondBody && !('$ref' in secondBody));
  const firstSchema = firstBody.content['application/json']?.schema;
  const secondSchema = secondBody.content['application/json']?.schema;
  assert.ok(firstSchema && '$ref' in firstSchema);
  assert.ok(secondSchema && '$ref' in secondSchema);

  assert.deepStrictEqual(spec.components.requestBodies?.SharedBody, {
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: { value: { type: 'string' } },
        },
      },
    },
  });
  assert.deepStrictEqual(
    Object.keys(schemaForRef(spec, firstSchema.$ref)['x-properties']),
    ['first'],
  );
  assert.deepStrictEqual(
    Object.keys(schemaForRef(spec, secondSchema.$ref)['x-properties']),
    ['second'],
  );
});

test('operations without bodies keep security credentials out of input schemas', async () => {
  const { spec } = await processDocument({
    spec: {
      openapi: '3.1.0',
      info: { title: 'Requests', version: '1.0.0' },
      components: {
        securitySchemes: {
          ApiKey: {
            type: 'apiKey',
            in: 'header',
            name: 'X-API-Key',
          },
        },
      },
      paths: {
        '/users/{id}': {
          post: {
            operationId: 'updateUser',
            parameters: [
              {
                in: 'path',
                name: 'id',
                required: true,
                schema: { type: 'string' },
              },
              {
                in: 'query',
                name: 'expand',
                schema: { type: 'boolean' },
              },
            ],
            security: [{ ApiKey: [] }],
            responses: {},
          },
        },
      },
    },
    plugins: [normalizeRequestBodies()],
  });

  const requestBody = spec.paths['/users/{id}']?.post?.requestBody;
  assert.ok(requestBody && !('$ref' in requestBody));
  const schemaRef = requestBody.content['application/empty']?.schema;
  assert.ok(schemaRef && '$ref' in schemaRef);
  assert.deepStrictEqual(schemaForRef(spec, schemaRef.$ref), {
    'x-inputname': 'UpdateUser',
    'x-requestbody': true,
    'x-properties': {
      id: { 'x-in': 'path', type: 'string' },
      expand: { 'x-in': 'query', type: 'boolean' },
    },
    'x-required': ['id'],
  });
});

test('a referenced request body whose schema is already an input schema is inlined, not left as a $ref', async () => {
  const { spec } = await processDocument({
    spec: {
      openapi: '3.1.0',
      info: { title: 'Requests', version: '1.0.0' },
      components: {
        schemas: {
          NoteInput: {
            type: 'object',
            'x-requestbody': true,
            required: ['text'],
            properties: { text: { type: 'string' } },
          },
        },
        requestBodies: {
          Note: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/NoteInput' },
              },
            },
          },
        },
      },
      paths: {
        '/notes': {
          post: {
            operationId: 'createNote',
            parameters: [],
            requestBody: { $ref: '#/components/requestBodies/Note' },
            responses: {},
          },
        },
      },
    },
    plugins: [normalizeRequestBodies()],
  });

  assert.deepStrictEqual(spec.paths['/notes']?.post?.requestBody, {
    required: true,
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/NoteInput' },
      },
    },
  });
});
