import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';
import type { OpenAPIObject, SchemaObject } from 'openapi3-ts/oas31';

import { render } from '@sdk-it/typescript';

function mapOf(value: SchemaObject): OpenAPIObject {
  return {
    openapi: '3.1.0',
    info: { title: 'Maps', version: '1.0.0' },
    paths: {
      '/maps': {
        post: {
          operationId: 'putMap',
          tags: ['maps'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Bag' },
              },
            },
          },
          responses: { '204': { description: 'Stored' } },
        },
      },
    },
    components: {
      schemas: {
        Bag: { type: 'object', additionalProperties: value },
      },
    },
  };
}

void test.each(['allOf', 'anyOf', 'oneOf'] as const, (keyword) =>
  test(`an empty ${keyword} under additionalProperties types and validates as an empty schema`, async () => {
    // Arrange
    const settings = { name: 'Maps', useTsExtension: true };
    const unconstrained = await render(mapOf({}), settings);

    // Act
    const files = await render(mapOf({ [keyword]: [] }), settings);

    // Assert
    assert.equal(files['models/bag.ts'], unconstrained['models/bag.ts']);
    assert.equal(files['inputs/maps.ts'], unconstrained['inputs/maps.ts']);
  }),
);
