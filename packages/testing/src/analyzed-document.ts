import assert from 'node:assert/strict';
import { inspect, isDeepStrictEqual } from 'node:util';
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
import { sortObjectKeys } from '@sdk-it/core/utils.js';

type Schema = SchemaObject | ReferenceObject;

/** A schema that a read gives, and how the union that holds it writes it. */
interface Part<T extends Schema> {
  schema: T;
  written: Schema;
}

/** The JSON text of a value, the same for every order of its keys. */
function jsonText(value: unknown): string {
  return JSON.stringify(value, (_key, held: unknown) =>
    typeof held === 'object' && held !== null && !Array.isArray(held)
      ? sortObjectKeys<unknown>({ ...held })
      : held,
  );
}

/** By code unit, which no locale changes. */
function byText(one: string, other: string): number {
  if (one === other) {
    return 0;
  }
  return one < other ? -1 : 1;
}

function kindRank(value: unknown): number {
  const kind = value === null ? 'null' : typeof value;
  return ['null', 'boolean', 'number', 'string', 'object'].indexOf(kind);
}

function byValue(one: unknown, other: unknown): number {
  if (typeof one === 'number' && typeof other === 'number') {
    return one - other;
  }
  if (typeof one === 'string' && typeof other === 'string') {
    return byText(one, other);
  }
  return (
    kindRank(one) - kindRank(other) || byText(jsonText(one), jsonText(other))
  );
}

function partRank({ schema, written }: Part<Schema>): number {
  if (!isRef(schema) && schema.type === 'null') {
    return 0;
  }
  return isRef(written) ? 1 : 2;
}

function byPart(one: Part<Schema>, other: Part<Schema>): number {
  const name = ({ written }: Part<Schema>) =>
    isRef(written) ? written.$ref : '';
  return (
    partRank(one) - partRank(other) ||
    byText(name(one), name(other)) ||
    byText(jsonText(one.schema), jsonText(other.schema))
  );
}

function inOrder<T extends Schema>(parts: Part<T>[]): T[] {
  return parts.toSorted(byPart).map(({ schema }) => schema);
}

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

/** The keys that lead to the first value that `written` holds in another way. */
function firstChange(value: unknown, written: unknown): string[] {
  if (
    typeof value !== 'object' ||
    value === null ||
    typeof written !== 'object' ||
    written === null
  ) {
    return [];
  }
  const members: [string, unknown][] = Object.entries(value);
  for (const [key, member] of members) {
    const copy = valueAtPointer(written, [key]);
    if (!Object.hasOwn(written, key) || !isDeepStrictEqual(member, copy)) {
      return [key, ...firstChange(member, copy)];
    }
  }
  return [];
}

/** The members as they are, after a check that none of them is there twice. */
function distinct<T>(
  members: T[],
  owner: string,
  same: (one: T, other: T) => boolean = isDeepStrictEqual,
): T[] {
  const place = (index: number) => {
    const member = members[index];
    return isRef(member) ? `${String(index)} (${member.$ref})` : String(index);
  };
  for (const [index, member] of members.entries()) {
    const first = members.findIndex((other) => same(other, member));
    if (first !== index) {
      assert.fail(
        `${owner} repeat ${JSON.stringify(member)}, at ${place(first)} and ${place(index)}`,
      );
    }
  }
  return members;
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
 * The OpenAPI document that `analyze()` gives, which JSON must hold as it is: a
 * key whose value is undefined would be lost in openapi.json. A value that JSON
 * changes or drops fails, and the error names the first path that differs. A
 * value that JSON cannot write, such as a cycle, fails with JSON's own error. A
 * read fails when the document holds nothing there, and names what it holds.
 *
 * `resolve`, `branches`, `literals`, `requestBody` and `parameter` follow a
 * `$ref`. `component`, `inline`, `property`, `propertyNames`, `items` and
 * `members` refuse one where they read, so a test says where it follows it. A
 * schema that a read gives can be a `$ref` itself. A response that is a `$ref`
 * is refused, and no read follows it.
 *
 * A union has no order, so `members`, `branches` and `literals` give its parts in
 * a fixed one: null, then what the document writes as a `$ref`, by that `$ref`,
 * then the schemas written in place, by their JSON text with sorted keys. The
 * values of `literals` are null, false, true, the numbers, the strings by code
 * unit, then any other value by that text. A test compares the list: a `Set`
 * hides a part that two members share.
 */
export class AnalyzedDocument {
  readonly #document: Analysis;
  readonly #operations: Record<string, OperationObject> = {};

  constructor(document: Analysis) {
    const json = JSON.stringify(document);
    const written: unknown = JSON.parse(json);
    if (!isDeepStrictEqual(document, written)) {
      const path = firstChange(document, written);
      assert.fail(
        `JSON does not hold the document: ${path.join(' > ')} is ${inspect(valueAtPointer(document, path))}`,
      );
    }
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
    if (isRef(response)) {
      assert.fail(
        `${endpoint} documents ${key} as a reference to ${response.$ref}, which is not read`,
      );
    }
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
      const id = `${parameter.in} ${parameter.name}`;
      assert.ok(
        !Object.hasOwn(parameters, id),
        `${endpoint} has the parameter ${id} twice`,
      );
      parameters[id] = parameter;
    }
    const key = `${location} ${name}`;
    return read(parameters, key, `${endpoint} has no parameter ${key}`);
  }

  componentNames(): string[] {
    return Object.keys(this.#document.components.schemas ?? {});
  }

  /** The schema of a component, which must be written in place: a `$ref` fails. */
  component(name: string): SchemaObject {
    const { schemas } = this.#document.components;
    return inline(
      read(schemas ?? {}, name, `the document has no component ${name}`),
      `the component ${name}`,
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

  /**
   * The members of a union, each as the document writes it, references included.
   * Two members that are written the same fail; a reference beside a copy of its
   * target passes, which `branches` and `literals` refuse.
   */
  members(schema: Schema, keyword: 'oneOf' | 'anyOf'): Schema[] {
    const union = this.inline(schema);
    const members = union[keyword];
    assert.ok(
      members,
      `the schema has no ${keyword}; ${thereIs(Object.keys(union))}`,
    );
    return inOrder(
      distinct(members, `the ${keyword} members of the schema`).map(
        (member) => ({ schema: member, written: member }),
      ),
    );
  }

  /**
   * Every schema that a value can match: the members of a union, with
   * references followed and inner unions flattened, one schema for each type
   * of a type array, or the schema itself. A member that is there twice in one
   * union fails, and so does a type that is there twice in one type array. Two
   * different members can give equal branches.
   */
  branches(schema: Schema): SchemaObject[] {
    return inOrder(
      this.#leaves(schema).flatMap((leaf) => {
        const { type: types } = leaf.schema;
        return Array.isArray(types)
          ? distinct(types, 'the types of a type array in the schema').map(
              (type) => ({ ...leaf, schema: { ...leaf.schema, type } }),
            )
          : [leaf];
      }),
    );
  }

  /**
   * The enum values of the schema, or of each member of a union, with
   * references followed and inner unions flattened. A member that is there twice
   * in one union fails, and so does a value that is there twice in one enum. A
   * value that two different members share is there once for each.
   */
  literals(schema: Schema): unknown[] {
    return this.#leaves(schema)
      .flatMap(({ schema: leaf }) => {
        const values: unknown[] | undefined = leaf.enum;
        assert.ok(
          values,
          `a branch of the schema has no enum; ${thereIs(Object.keys(leaf))}`,
        );
        return distinct(values, 'the values of an enum in the schema');
      })
      .toSorted(byValue);
  }

  #leaves(schema: Schema): Part<SchemaObject>[] {
    const resolved = this.resolve(schema);
    const members = resolved.oneOf ?? resolved.anyOf;
    if (!members) {
      return [{ schema: resolved, written: schema }];
    }
    return distinct(
      members,
      'the members of a union in the schema',
      (one, other) => this.#isSameMember(one, other),
    ).flatMap((member) => this.#leaves(member));
  }

  // Two components can have one shape, so two references are the same by name.
  #isSameMember(one: Schema, other: Schema): boolean {
    return isRef(one) && isRef(other)
      ? one.$ref === other.$ref
      : isDeepStrictEqual(this.resolve(one), this.resolve(other));
  }
}
