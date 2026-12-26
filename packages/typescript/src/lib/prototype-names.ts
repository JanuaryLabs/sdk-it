import type {
  ContentObject,
  ParameterObject,
  ReferenceObject,
  RequestBodyObject,
  ResponseObject,
  SchemaObject,
} from 'openapi3-ts/oas31';

import { isEmpty, isRef } from '@sdk-it/core';
import {
  type DocumentPlugin,
  iterateOperations,
  subschemas,
} from '@sdk-it/spec';

const reason =
  'JavaScript reads that name as the prototype of an object, so the generated client would drop the value; rename it in the spec';

/**
 * Refuses a document with a property or a parameter named `__proto__`, and
 * names its place: the validator and the serializers of a generated client
 * build plain objects, where that name sets the prototype.
 */
export function refusePrototypeNames(): DocumentPlugin {
  return {
    name: 'refuse-prototype-names',
    process({ spec }) {
      const { schemas, parameters, requestBodies, responses } = spec.components;
      for (const [name, schema] of Object.entries(schemas)) {
        checkSchema(schema, `components.schemas.${name}`);
      }
      for (const [name, parameter] of Object.entries(parameters ?? {})) {
        checkParameter(parameter, `components.parameters.${name}`);
      }
      for (const [name, body] of Object.entries(requestBodies ?? {})) {
        checkContent(body, `components.requestBodies.${name}`);
      }
      for (const [name, response] of Object.entries(responses ?? {})) {
        checkContent(response, `components.responses.${name}`);
      }
      for (const { entry, operation } of iterateOperations(spec)) {
        const endpoint = `${entry.method.toUpperCase()} ${entry.path}`;
        for (const parameter of operation.parameters ?? []) {
          checkParameter(parameter, endpoint);
        }
        checkContent(operation.requestBody, `the request body of ${endpoint}`);
        for (const [status, response] of Object.entries<
          ResponseObject | ReferenceObject
        >(operation.responses ?? {})) {
          checkContent(response, `the ${status} response of ${endpoint}`);
        }
      }
    },
  };
}

function checkParameter(
  parameter: ParameterObject | ReferenceObject,
  place: string,
) {
  if (isRef(parameter)) {
    return;
  }
  if (parameter.name === '__proto__') {
    throw new TypeError(
      `The ${parameter.in} parameter "__proto__" of ${place} cannot be generated: ${reason}`,
    );
  }
  const own = `the ${parameter.in} parameter ${JSON.stringify(parameter.name)} of ${place}`;
  checkSchema(parameter.schema, own);
  checkContent(parameter, own);
}

/** Checks the schema of each media type; a reference is checked where it points. */
function checkContent(
  holder:
    | ParameterObject
    | RequestBodyObject
    | ResponseObject
    | ReferenceObject
    | undefined,
  place: string,
) {
  if (isRef(holder)) {
    return;
  }
  const content: ContentObject = holder?.content ?? {};
  for (const [type, media] of Object.entries(content)) {
    checkSchema(media.schema, `${place} (${type})`);
  }
}

function checkSchema(
  schema: SchemaObject | ReferenceObject | undefined,
  place: string,
) {
  if (isEmpty(schema) || typeof schema !== 'object' || isRef(schema)) {
    return;
  }
  if (Object.hasOwn(schema.properties ?? {}, '__proto__')) {
    throw new TypeError(
      `The property "__proto__" of ${place} cannot be generated: ${reason}`,
    );
  }
  for (const [segment, child] of subschemas(schema)) {
    checkSchema(child, `${place}/${segment}`);
  }
}
