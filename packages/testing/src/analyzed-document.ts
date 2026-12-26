import assert from 'node:assert/strict';
import type {
  ContentObject,
  OperationObject,
  ParameterLocation,
  ParameterObject,
  PathsObject,
  ReferenceObject,
  RequestBodyObject,
  ResponseObject,
  SchemaObject,
} from 'openapi3-ts/oas31';

import { valueAtPointer } from '@sdk-it/core/json-pointer.js';
import { type Method, methods } from '@sdk-it/core/paths.js';
import { followRef, isRef } from '@sdk-it/core/ref.js';
import type { OpenAPIComponentsObject } from '@sdk-it/core/security.js';

type Schema = SchemaObject | ReferenceObject;

/** An operation as a generated client names it, such as `GET /items/{id}`. */
export type Endpoint = `${Uppercase<Method>} /${string}`;

function thereIs(keys: string[]): string {
  return `it has ${keys.join(', ') || 'none'}`;
}

function read<T>(
  record: Readonly<Record<string, T>>,
  key: string,
  missing: string,
): T {
  const entries = new Map(Object.entries(record));
  const value = entries.get(key);
  assert.ok(value !== undefined, `${missing}; ${thereIs([...entries.keys()])}`);
  return value;
}

function readSchema(
  content: ContentObject | undefined,
  mediaType: string,
  owner: string,
): Schema {
  const missing = `${owner} has no ${mediaType} body`;
  const { schema } = read(content ?? {}, mediaType, missing);
  assert.ok(schema, `${missing} with a schema`);
  return schema;
}

function inline(schema: Schema, name: string): SchemaObject {
  if (isRef(schema)) {
    assert.fail(`${name} is a reference to ${schema.$ref}; resolve it first`);
  }
  return schema;
}

function readProperties(schema: Schema, name: string): Record<string, Schema> {
  const object = inline(schema, name);
  assert.ok(
    object.properties,
    `${name} has no properties; ${thereIs(Object.keys(object))}`,
  );
  return object.properties;
}

// openapi3-ts types a response by its status as any. Every response has a description.
function isResponse(value: unknown): value is ResponseObject {
  return (
    typeof value === 'object' &&
    value !== null &&
    !isRef(value) &&
    'description' in value &&
    typeof value.description === 'string'
  );
}

/** The part of the result of `analyze()` that holds the OpenAPI document. */
export interface Analysis {
  paths: PathsObject;
  components: OpenAPIComponentsObject;
}

/**
 * The OpenAPI document that `analyze()` gives. A read fails when the document
 * holds nothing there, and names what it holds. A read into a schema refuses a
 * `$ref`, so a test says where it follows one: with `resolve`, or with
 * `branches` and `literals`, which read through each reference.
 */
export class AnalyzedDocument {
  readonly #document: Analysis;
  readonly #operations: Record<string, OperationObject> = {};

  constructor(document: Analysis) {
    this.#document = document;
    for (const [path, item] of Object.entries(document.paths)) {
      for (const method of methods) {
        const operation = item[method];
        if (operation) {
          this.#operations[`${method.toUpperCase()} ${path}`] = operation;
        }
      }
    }
  }

  operation(endpoint: Endpoint): OperationObject {
    return read(
      this.#operations,
      endpoint,
      `the document has no operation ${endpoint}`,
    );
  }

  statuses(endpoint: Endpoint): string[] {
    const { responses } = this.operation(endpoint);
    assert.ok(responses, `${endpoint} documents no responses`);
    return Object.keys(responses);
  }

  response(endpoint: Endpoint, status: number): ResponseObject {
    const statuses = this.statuses(endpoint);
    const key = String(status);
    assert.ok(
      statuses.includes(key),
      `${endpoint} documents no ${key}; it documents ${statuses.join(', ') || 'none'}`,
    );
    const response = valueAtPointer(this.operation(endpoint).responses, [key]);
    assert.ok(
      isResponse(response),
      `${endpoint} documents ${key} with no response object`,
    );
    return response;
  }

  body(
    endpoint: Endpoint,
    status: number,
    mediaType = 'application/json',
  ): Schema {
    const { content } = this.response(endpoint, status);
    return readSchema(
      content,
      mediaType,
      `the ${String(status)} of ${endpoint}`,
    );
  }

  requestBody(endpoint: Endpoint, mediaType = 'application/json'): Schema {
    const { requestBody } = this.operation(endpoint);
    assert.ok(requestBody, `${endpoint} documents no request body`);
    const { content } = isRef(requestBody)
      ? followRef<RequestBodyObject>(this.#document, requestBody.$ref)
      : requestBody;
    return readSchema(content, mediaType, `the request of ${endpoint}`);
  }

  /** The parameter that its location and name identify, as OpenAPI does. */
  parameter(
    endpoint: Endpoint,
    location: ParameterLocation,
    name: string,
  ): ParameterObject {
    const parameters: Record<string, ParameterObject> = {};
    for (const entry of this.operation(endpoint).parameters ?? []) {
      const parameter = isRef(entry)
        ? followRef<ParameterObject>(this.#document, entry.$ref)
        : entry;
      parameters[`${parameter.in} ${parameter.name}`] = parameter;
    }
    const key = `${location} ${name}`;
    return read(parameters, key, `${endpoint} has no parameter ${key}`);
  }

  componentNames(): string[] {
    return Object.keys(this.#document.components.schemas ?? {});
  }

  component(name: string): SchemaObject {
    const { schemas } = this.#document.components;
    return this.resolve(
      read(schemas ?? {}, name, `the document has no component ${name}`),
    );
  }

  /** The schema itself, or the one that its reference points at. */
  resolve(schema: Schema): SchemaObject {
    return isRef(schema) ? followRef(this.#document, schema.$ref) : schema;
  }

  /** The schema, which must be written in place: a `$ref` fails. */
  inline(schema: Schema): SchemaObject {
    return inline(schema, 'the schema');
  }

  /** The schema of a property, or of a property inside it by each next name. */
  property(schema: Schema, ...names: [string, ...string[]]): Schema {
    let current = schema;
    let owner = 'the schema';
    for (const name of names) {
      current = read(
        readProperties(current, owner),
        name,
        `${owner} has no property ${name}`,
      );
      owner = name;
    }
    return current;
  }

  propertyNames(schema: Schema): string[] {
    return Object.keys(readProperties(schema, 'the schema'));
  }

  items(schema: Schema): Schema {
    const array = this.inline(schema);
    assert.ok(
      array.items,
      `the schema has no items; ${thereIs(Object.keys(array))}`,
    );
    return array.items;
  }

  /** The members of a union as the document writes them, references included. */
  members(schema: Schema, keyword: 'oneOf' | 'anyOf'): Schema[] {
    const union = this.inline(schema);
    const members = union[keyword];
    assert.ok(
      members,
      `the schema has no ${keyword}; ${thereIs(Object.keys(union))}`,
    );
    return members;
  }

  /**
   * Every schema that a value can match: the members of a union, with
   * references followed and inner unions flattened, one schema for each type
   * of a type array, or the schema itself.
   */
  branches(schema: Schema): SchemaObject[] {
    const resolved = this.resolve(schema);
    const members = resolved.oneOf ?? resolved.anyOf;
    if (members) {
      return members.flatMap((member) => this.branches(member));
    }
    return Array.isArray(resolved.type)
      ? resolved.type.map((type) => ({ ...resolved, type }))
      : [resolved];
  }

  /** The enum values of each branch, in order. */
  literals(schema: Schema): unknown[] {
    return this.branches(schema).flatMap((branch) => {
      const values: unknown[] | undefined = branch.enum;
      assert.ok(
        values,
        `a branch of the schema has no enum; ${thereIs(Object.keys(branch))}`,
      );
      return values;
    });
  }
}
