import type { ReferenceObject, SchemaObject } from 'openapi3-ts/oas31';

import { followRef, isEmpty, isRef, resolveRef } from '@sdk-it/core';
import { type IR, annotationsOf } from '@sdk-it/spec';

import { Code, isRecord } from './code.ts';

/**
 * Generate example values for OpenAPI schemas
 * This emitter creates sample input payloads for API documentation and code snippets.
 * An example that only an expression can make is a `Code`; every other one is data.
 */
export class SnippetEmitter {
  private spec: IR;
  public generatedRefs: Set<string> = new Set<string>();
  private cache = new Map<string, unknown>();

  constructor(spec: IR) {
    this.spec = spec;
  }

  public object(
    schema: SchemaObject | ReferenceObject,
  ): Record<string, unknown> {
    const schemaObj = resolveRef(this.spec, schema);
    const result: Record<string, unknown> = {};
    const properties = schemaObj.properties ?? {};

    for (const [propName, propSchema] of Object.entries(properties)) {
      const isRequired = (schemaObj.required ?? []).includes(propName);
      const resolvedProp = resolveRef(this.spec, propSchema);

      if (
        isRequired ||
        resolvedProp.const !== undefined ||
        resolvedProp.example !== undefined ||
        annotationsOf(propSchema, this.spec).default !== undefined
      ) {
        result[propName] = this.handle(propSchema);
      }
    }

    if (typeof schemaObj.additionalProperties === 'object') {
      result['additionalPropExample'] = this.handle(
        schemaObj.additionalProperties,
      );
    }

    return result;
  }

  public array(schema: SchemaObject | ReferenceObject): unknown[] {
    const schemaObj = resolveRef(this.spec, schema);
    const itemsSchema = schemaObj.items;
    if (!itemsSchema) {
      return [];
    }

    const count = Math.min(schemaObj.minItems ?? 1, 2);
    const result: unknown[] = [];

    for (let i = 0; i < count; i++) {
      result.push(this.handle(itemsSchema));
    }

    return result;
  }

  public string(schema: SchemaObject): string | Code {
    switch (schema.format) {
      case 'date-time':
      case 'datetime':
        return `2025-07-17T09:08:00.097Z`;
      case 'date':
        return `2025-07-17`;
      case 'time':
        return `09:08:00.097Z`;
      case 'email':
        return 'user@example.com';
      case 'uuid':
        return '123e4567-e89b-12d3-a456-426614174000';
      case 'uri':
      case 'url':
        return 'https://example.com';
      case 'ipv4':
        return '192.168.1.1';
      case 'ipv6':
        return '2001:0db8:85a3:0000:0000:8a2e:0370:7334';
      case 'hostname':
        return 'example.com';
      case 'binary':
      case 'byte':
        return new Code(`new Blob(['example'], { type: 'text/plain' })`);
      default:
        return isEmpty(schema.pattern)
          ? 'example'
          : `string matching ${schema.pattern}`;
    }
  }

  public number(schema: SchemaObject): number {
    let value: number;
    if (typeof schema.exclusiveMinimum === 'number') {
      value = schema.exclusiveMinimum + 1;
    } else if (typeof schema.minimum === 'number') {
      value = schema.minimum;
    } else {
      value = schema.type === 'integer' ? 42 : 42.42;
    }

    if (
      typeof schema.exclusiveMaximum === 'number' &&
      value >= schema.exclusiveMaximum
    ) {
      value = schema.exclusiveMaximum - 1;
    } else if (typeof schema.maximum === 'number' && value > schema.maximum) {
      value = schema.maximum;
    }

    const step = schema.multipleOf;
    if (typeof step === 'number' && step > 0) {
      // Counted in steps, since 0.7 / 0.001 is 699.9999999999999 and
      // 700 * 0.001 is 0.7000000000000001: a quotient within rounding of a
      // whole number is that number, and a multiple prints at the step's
      // decimal places.
      const [mantissa = '', exponent = '0'] = String(step).split('e');
      const decimals = Math.max(
        0,
        (mantissa.split('.')[1]?.length ?? 0) - Number(exponent),
      );
      const steps = (bound: number) => {
        const quotient = bound / step;
        const whole = Math.round(quotient);
        return Math.abs(quotient - whole) < 1e-9 ? whole : quotient;
      };
      const multiple = (count: number) =>
        Number((count * step).toFixed(decimals));
      let count = Math.ceil(steps(value));
      if (
        typeof schema.exclusiveMaximum === 'number' &&
        multiple(count) >= schema.exclusiveMaximum
      ) {
        count = Math.ceil(steps(schema.exclusiveMaximum)) - 1;
      } else if (
        typeof schema.maximum === 'number' &&
        multiple(count) > schema.maximum
      ) {
        count = Math.floor(steps(schema.maximum));
      }
      value = multiple(count);
    }

    return schema.type === 'integer' ? Math.floor(value) : value;
  }

  public boolean(): boolean {
    return true;
  }

  public null(): null {
    return null;
  }

  public ref($ref: string): unknown {
    const refKey = $ref.slice($ref.lastIndexOf('/') + 1);

    if (this.cache.has($ref)) {
      return this.cache.get($ref);
    }

    this.cache.set($ref, { _ref: refKey });

    const resolved = followRef(this.spec, $ref);
    const result = this.handle(resolved);

    this.cache.set($ref, result);
    return result;
  }

  public allOf(schemas: (SchemaObject | ReferenceObject)[]): unknown {
    const initial: Record<string, unknown> = {};
    return schemas.reduce<Record<string, unknown>>((result, schema) => {
      const example = this.handle(schema);
      if (isRecord(example)) {
        return { ...result, ...example };
      }
      return result;
    }, initial);
  }

  public anyOf(schemas: (SchemaObject | ReferenceObject)[]): unknown {
    const [first] = schemas;
    if (first === undefined) return {};
    return this.handle(first);
  }

  public oneOf(schemas: (SchemaObject | ReferenceObject)[]): unknown {
    const [first] = schemas;
    if (first === undefined) return {};
    return this.handle(first);
  }

  public enum(schema: SchemaObject): unknown {
    return Array.isArray(schema.enum) && schema.enum.length > 0
      ? schema.enum[0]
      : undefined;
  }

  public handle(schemaOrRef: SchemaObject | ReferenceObject): unknown {
    if (isRef(schemaOrRef)) {
      const target = resolveRef(this.spec, schemaOrRef);
      const { default: value } = annotationsOf(schemaOrRef, this.spec);
      return target.const === undefined &&
        target.example === undefined &&
        value !== undefined
        ? value
        : this.ref(schemaOrRef.$ref);
    }

    const schema = resolveRef(this.spec, schemaOrRef);

    if (schema.const !== undefined) {
      return schema.const;
    }

    if (schema.example !== undefined) {
      return schema.example;
    }

    if (schema.default !== undefined) {
      return schema.default;
    }

    if (schema.allOf && Array.isArray(schema.allOf)) {
      return this.allOf(schema.allOf);
    }
    if (schema.anyOf && Array.isArray(schema.anyOf)) {
      return this.anyOf(schema.anyOf);
    }
    if (schema.oneOf && Array.isArray(schema.oneOf)) {
      return this.oneOf(schema.oneOf);
    }

    if (schema.enum && Array.isArray(schema.enum) && schema.enum.length > 0) {
      return this.enum(schema);
    }

    const types = Array.isArray(schema.type)
      ? schema.type
      : schema.type
        ? [schema.type]
        : [];

    if (types.length === 0) {
      if (
        schema.properties ||
        (schema.additionalProperties ?? false) !== false
      ) {
        return this.object(schema);
      } else if (schema.items) {
        return this.array(schema);
      }
      return 'example';
    }

    const primaryType = types.find((t) => t !== 'null') ?? types[0];

    switch (primaryType) {
      case 'string':
        return this.string(schema);
      case 'number':
      case 'integer':
        return this.number(schema);
      case 'boolean':
        return this.boolean();
      case 'object':
        return this.object(schema);
      case 'array':
        return this.array(schema);
      case 'null':
        return this.null();
      default:
        return 'unknown';
    }
  }
}
