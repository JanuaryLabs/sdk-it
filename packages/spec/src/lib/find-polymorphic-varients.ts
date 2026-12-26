import { groupBy, uniqBy } from 'lodash-es';
import type {
  ReferenceObject,
  SchemaObject,
  SchemaObjectType,
} from 'openapi3-ts/oas31';

import { camelcase, isEmpty, isRef, resolveRef } from '@sdk-it/core';

import { coerceTypes } from './is.ts';
import { isBlank } from './json.ts';
import type { IR, ProcessedSchemaObject } from './types.ts';

export type Varient = {
  /** A word or a property name, or the `const` that tells the branch apart, which can be any JSON value. */
  name: unknown;
  type: string;
  position: number;
  priority?: number;
  description?: string;
  /** The property that names the branch, or its `const`, as in `name`. */
  source?: unknown;
  static?: boolean;
  subtype?: SchemaObjectType;
};

const groupSchemasByType = (
  spec: IR,
  schemas: (SchemaObject | ReferenceObject)[],
) => {
  const groups = schemas.reduce<
    Partial<{
      [
        K in SchemaObjectType | '$ref' | 'oneOf' | 'anyOf'
      ]: K extends SchemaObjectType
        ? { schema: SchemaObject; position: number }[]
        : K extends 'oneOf' | 'anyOf'
          ? { schema: (SchemaObject | ReferenceObject)[]; position: number }[]
          : { schema: ReferenceObject; position: number }[];
    }>
  >((acc, schema, index) => {
    if (isRef(schema)) {
      const referenced = resolveRef(spec, schema);
      const [type] = coerceTypes(referenced, false);
      if (type !== undefined) {
        (acc[type] ??= []).push({ schema: referenced, position: index });
      }
      return acc;
    }

    if (isRef(schema.items)) {
      const referenced = resolveRef(spec, schema.items);
      acc.array ??= [];
      acc.array.push({
        schema: { ...schema, items: referenced },
        position: index,
      });
      return acc;
    }
    if (schema.oneOf) {
      acc['oneOf'] ??= [];
      acc['oneOf'].push({ schema: schema.oneOf, position: index });
      return acc;
    }
    if (schema.anyOf) {
      acc['oneOf'] ??= [];
      acc['oneOf'].push({ schema: schema.anyOf, position: index });
      return acc;
    }
    // The declared type groups a blank constant, below.
    const constant: unknown = schema.const;
    if (!isBlank(constant)) {
      switch (typeof constant) {
        case 'string':
          acc.string ??= [];
          acc.string.push({ schema, position: index });
          return acc;
        case 'number':
          acc.number ??= [];
          acc.number.push({ schema, position: index });
          return acc;
        case 'boolean':
          acc.boolean ??= [];
          acc.boolean.push({ schema, position: index });
          return acc;
        default:
          throw new Error(
            `Unsupported const type: ${typeof constant} for ${JSON.stringify(constant)}`,
          );
      }
    }

    const [type] = coerceTypes(schema, false);
    if (type !== undefined) {
      (acc[type] ??= []).push({ schema, position: index });
    }
    return acc;
  }, {});

  return groups;
};

export function findVarients(
  spec: IR,
  schemas: (SchemaObject | ReferenceObject)[],
): Varient[] {
  let varients: Varient[] = [];
  const schemasByType = groupSchemasByType(spec, schemas);
  if (!isEmpty(schemasByType.string)) {
    for (const { schema, position } of schemasByType.string) {
      const constant: unknown = schema.const;
      if (constant !== undefined) {
        varients.push({
          name: isBlank(constant) ? 'empty' : constant,
          type: 'string',
          position,
          priority: 100 - varients.length,
        });
        continue;
      }

      if (!isBlank(schema.format)) {
        varients.push({
          name: camelcase(schema.format),
          type: 'string',
          position,
          priority: 90 - varients.length,
        });
        continue;
      }

      // if (!isEmpty(schema.enum)) {
      //   for (const enumValue of schema.enum) {
      //     if (enumValue === '') {
      //       varients.push({
      //         name: 'empty',
      //         type: 'string',
      //         position,
      //         priority: 80 - varients.length,
      //       });
      //       continue;
      //     }
      //     varients.push({
      //       name: enumValue,
      //       type: 'string',
      //       position,
      //       priority: 80 - varients.length,
      //     });
      //   }
      //   continue;
      // }

      varients.push({ name: 'text', type: 'string', position });
    }
    varients = uniqBy(varients, (it) => it.name);
  }

  if (!isEmpty(schemasByType.number) || !isEmpty(schemasByType.integer)) {
    const schemas = [
      ...(schemasByType.number ?? []),
      ...(schemasByType.integer ?? []),
    ];
    for (const { schema, position } of schemas) {
      if (schema.format === 'int64') {
        varients.push({
          name: 'integer',
          type: 'number',
          position,
          priority: 90 - varients.length,
        });
        continue;
      }
      if (schema.format === 'float') {
        varients.push({
          name: 'float',
          type: 'number',
          position,
          priority: 90 - varients.length,
        });
        continue;
      }
      if (schema.format === 'double') {
        varients.push({
          name: 'double',
          type: 'number',
          position,
          priority: 90 - varients.length,
        });
        continue;
      }
      varients.push({ name: 'number', type: 'number', position });
    }
  }

  if (!isEmpty(schemasByType.array)) {
    for (const { schema, position } of schemasByType.array) {
      const items = schema.items;
      if (!items) {
        varients.push({ name: 'any', type: 'array', position });
        continue;
      }
      const [type] = isRef(items) ? [] : coerceTypes(items);
      if (type === 'string') {
        varients.push({
          name: 'textList',
          type: 'array',
          subtype: 'string',
          position,
        });
        continue;
      }
      if (type === 'number') {
        varients.push({
          name: 'numList',
          type: 'array',
          subtype: 'number',
          position,
        });
        continue;
      }
      if (type === 'integer') {
        varients.push({
          name: 'intList',
          type: 'array',
          subtype: 'integer',
          position,
        });
        continue;
      }
      if (type === 'object') {
        const subvarients = findVarients(spec, [items]);
        for (const subvarient of subvarients) {
          varients.push({
            ...subvarient,
            type: 'array',
            position,
          });
        }
        continue;
      }
      if (type === 'array') {
        const subvarients = findVarients(spec, [items]);
        for (const subvarient of subvarients) {
          varients.push({
            ...subvarient,
            name: `${String(subvarient.name)}Matrix`,
            type: 'array',
            position,
          });
        }
        continue;
      }
      varients.push({ name: 'list', type: 'array', position });
    }
  }

  if (!isEmpty(schemasByType.$ref)) {
    const subvarients = findVarients(
      spec,
      schemasByType.$ref.map((it) => resolveRef(spec, it.schema)),
    );
    varients.push(
      ...subvarients.map((it) => ({
        ...it,
      })),
    );
  }

  if (!isEmpty(schemasByType.oneOf)) {
    for (const { schema, position } of schemasByType.oneOf) {
      const subvarients = findVarients(spec, schema);
      varients.push(
        ...subvarients.map((it) => ({
          ...it,
          position,
        })),
      );
    }
  }

  const matrix: Varient[][] = [];

  for (const { schema, position } of schemasByType.object ?? []) {
    if (!isBlank(schema.additionalProperties)) {
      varients.push({ name: 'object', type: 'object', position });
      continue;
    }
    const processed: ProcessedSchemaObject = schema;
    if (isEmpty({ ...processed.properties, ...processed['x-properties'] })) {
      continue;
    }

    for (const key of ['properties', 'x-properties'] as const) {
      if (!processed[key]) continue;
      const entries = Object.entries(processed[key]);
      const list = entries.map(([propertyName, schemaOrRef]) => {
        const schema = resolveRef(spec, schemaOrRef);
        const name: unknown = schema.const ?? schema.enum?.[0] ?? propertyName;
        if (schema.type === 'string') {
          return {
            static: true,
            subtype: 'string',
            source: name,
            name: name,
            type: 'object',
            position,
          } satisfies Varient;
        }
        return {
          subtype: 'string',
          source: name,
          name: name,
          type: 'object',
          position,
        } satisfies Varient;
      });
      matrix.push([...new Set(list)].sort((a) => (a.static ? -1 : 1)));
    }
    if (matrix.length === 0) {
      throw new Error(
        'No valid objects found. Please check your OpenAPI spec.',
      );
    }
  }

  for (const row of matrix) {
    for (const prop of row) {
      // check if this prop is unique across all rows
      const isUnique = matrix.every((it) =>
        it === row ? true : !it.some((p) => p.name === prop.name),
      );
      if (isUnique) {
        varients.push(prop);
        break;
      }
    }
  }

  // Sort all variants by priority (highest first), then by original position
  return varients.sort((a, b) => {
    if (a.priority !== undefined && b.priority !== undefined) {
      // Both have priority
      if (a.priority !== b.priority) {
        return b.priority - a.priority; // Higher priority first
      }
      // Priorities are equal, sort by original position as a tie-breaker
      return a.position - b.position;
    } else if (a.priority !== undefined) {
      return -1; // 'a' comes first
    } else if (b.priority !== undefined) {
      return 1; // 'b' comes first
    } else {
      // Neither has priority. Keep their relative order from before this sort.
      // This relies on a stable sort (standard in ES2019+).
      // Returning 0 preserves the order in which they were added to the 'varients' array.
      return 0;
    }
  });
}

export function findPolymorphicVarients(
  spec: IR,
  schemas: (SchemaObject | ReferenceObject)[],
): Varient[] {
  const varients = findVarients(spec, schemas);
  // prepend '-' to prevent key sortings
  return Object.values(groupBy(varients, (it) => `-${it.position}`)).flatMap(
    (group) => {
      const first = group[0];
      return first ? [first] : [];
    },
  );
}
