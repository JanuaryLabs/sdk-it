import { mergeWith, uniq } from 'lodash-es';
import assert from 'node:assert';
import type {
  ReferenceObject,
  SchemaObject,
  SchemaObjectType,
} from 'openapi3-ts/oas31';

import { isEmpty, isRef, notRef, resolveRef, snakecase } from '@sdk-it/core';

import { findVarients } from '../find-polymorphic-varients.js';
import { formatName } from '../format-name.js';
import { isPrimitiveSchema } from '../is-primitive-schema.js';
import { coerceTypes } from '../is.js';
import { isNullSchema } from '../null-schema.js';
import type { IRPlugin } from '../processing.js';
import type { IR } from '../types.js';

/**
 * Where a schema sits: `merging` is the chain of components an allOf is
 * merging into it, and `enclosing` the components that hold it beneath a
 * property or an item. An allOf member that names a merging component is a
 * cycle that no merge ends; one that names an enclosing component is a
 * recursive type and stays a reference.
 */
interface SchemaPath {
  owner?: string;
  merging: readonly string[];
  enclosing: ReadonlySet<string>;
}

function beneath(path: SchemaPath): SchemaPath {
  return {
    merging: [],
    enclosing: new Set([
      ...path.enclosing,
      ...path.merging,
      ...(path.owner ? [path.owner] : []),
    ]),
  };
}

function normalizeSchemaObjects(
  spec: IR,
  schemas: (SchemaObject | ReferenceObject)[],
  path: SchemaPath,
) {
  for (const schema of schemas) {
    if (isRef(schema)) continue;

    // JSON Schema requires allOf, anyOf and oneOf to be non-empty; an empty
    // one constrains nothing, so every host reads the schema without it.
    for (const keyword of ['allOf', 'anyOf', 'oneOf'] as const) {
      if (schema[keyword]?.length === 0) delete schema[keyword];
    }

    // JSON Schema lists required names on the parent object. An OAS 3.0 style
    // `required: true` on a property moves there; any other non-array
    // `required` (a boolean on the schema itself) says nothing and goes.
    if (schema.required !== undefined && !Array.isArray(schema.required)) {
      delete schema.required;
    }
    for (const [key, property] of Object.entries(schema.properties ?? {})) {
      // The document breaks its own type here, so read the value as it is.
      const flag: unknown = notRef(property) ? property.required : undefined;
      if (flag === true) {
        schema.required = uniq([...(schema.required ?? []), key]);
      }
    }

    if (!isEmpty(schema.properties)) {
      schema.type ??= 'object';
      delete schema.oneOf;
      delete schema.anyOf;
      normalizeSchemaObjects(
        spec,
        Object.values(schema.properties),
        beneath(path),
      );
      for (const [key, value] of Object.entries(schema.properties)) {
        if (
          notRef(value) &&
          isPrimitiveSchema(value) &&
          schema.default?.[key] !== undefined
        ) {
          value.default ??= schema.default[key];
          delete schema.default?.[key];
        }
      }
      delete schema.default;
    }

    if (!isEmpty(schema['x-properties'])) {
      normalizeSchemaObjects(
        spec,
        Object.values(schema['x-properties']),
        beneath(path),
      );
    }

    if (typeof schema.additionalProperties === 'object') {
      normalizeSchemaObjects(
        spec,
        [schema.additionalProperties],
        beneath(path),
      );
    }

    if (!isEmpty(schema.prefixItems)) {
      schema.type = 'array';
      normalizeSchemaObjects(spec, schema.prefixItems, beneath(path));
    }

    // items: false closes a tuple; it is no schema to normalize.
    const declaredItems: unknown = schema.items;
    if (declaredItems !== false && !isEmpty(schema.items)) {
      delete schema.oneOf;
      delete schema.anyOf;
      schema.type = 'array';
      normalizeSchemaObjects(spec, [schema.items], beneath(path));
      const items = resolveRef<SchemaObject>(spec, schema.items);
      if (Array.isArray(items.default)) {
        schema.default ??= structuredClone(items.default);
      }
      delete items.default;
    }

    if (!isEmpty(schema.anyOf) && !isEmpty(schema.oneOf)) {
      delete schema.anyOf;
    }

    if (isEmpty(schema.enum)) {
      delete schema.enum;
    }

    if (!isEmpty(schema.enum)) {
      if (schema.enum.length === 1) {
        schema.const = schema.enum[0];
        delete schema.enum;
      } else {
        const valuesSet = new Set<string>();
        const valuesList = [];
        for (const value of schema.enum) {
          const formattedValue = formatName(snakecase(formatName(value)));
          if (!valuesSet.has(formattedValue)) {
            valuesSet.add(formattedValue);
            valuesList.push(value);
          }
        }
        schema.enum = valuesList;
      }
      delete schema.allOf;
    }

    if (
      !isEmpty(schema.allOf) &&
      schema.allOf.some((item) => isRef(item) && path.enclosing.has(item.$ref))
    ) {
      // A recursive member keeps the allOf an intersection of references.
      for (const item of schema.allOf) {
        if (notRef(item)) normalizeSchemaObjects(spec, [item], path);
      }
      const [only] = schema.allOf;
      if (schema.allOf.length === 1 && isRef(only)) {
        schema.$ref = only.$ref;
        delete schema.allOf;
      }
    } else if (!isEmpty(schema.allOf)) {
      const schemas = schema.allOf;
      const resolved = schemas.map((item) =>
        resolveRef<SchemaObject>(spec, item),
      );
      const hasObjects = resolved.some((item) => item.type === 'object');
      const hasOtherTypes = resolved.some(
        (item) => item.type && item.type !== 'object',
      );
      if (hasObjects && hasOtherTypes) {
        assert(false, `allOf must be an object`);
      }
      mergeWith(
        schema,
        ...resolved.map((resolvedSchema, index) => {
          const sourceSchema = schemas[index];
          if (isRef(sourceSchema)) {
            if (path.merging.includes(sourceSchema.$ref)) {
              throw new Error(
                `Circular allOf reference detected: ${[
                  ...path.merging,
                  sourceSchema.$ref,
                ].join(' -> ')}`,
              );
            }
            normalizeSchemaObjects(spec, [resolvedSchema], {
              ...path,
              merging: [...path.merging, sourceSchema.$ref],
            });
          } else {
            normalizeSchemaObjects(spec, [resolvedSchema], path);
          }
          return resolvedSchema;
        }),
        unionRequired,
      );
      delete schema.allOf;
    } else {
      delete schema.allOf;
    }

    if (
      schema.type === 'object' &&
      isEmpty(schema.properties) &&
      typeof schema.additionalProperties === 'object' &&
      !isEmpty(schema.additionalProperties) &&
      notRef(schema.additionalProperties) &&
      !isEmpty(schema.additionalProperties.properties)
    ) {
      normalizeSchemaObjects(
        spec,
        Object.values(schema.additionalProperties.properties),
        beneath(path),
      );
    }

    for (const kind of ['oneOf', 'anyOf'] as const) {
      if (!isEmpty(schema[kind])) {
        delete schema.type;
        normalizeSchemaObjects(spec, schema[kind], path);
        if (isEmpty(schema[kind])) {
          continue;
        }

        let enumSchemaIndex = -1;
        const enumValues: string[] = [];
        for (let index = 0; index < schema[kind].length; index++) {
          const item = schema[kind][index];
          if (notRef(item) && item.type === 'string') {
            if (item.enum && item.enum.length > 1) {
              enumValues.push(...item.enum);
              if (enumSchemaIndex === -1) {
                enumSchemaIndex = index;
              }
            }
          }
        }
        if (enumSchemaIndex !== -1) {
          const enumSchema = schema[kind][enumSchemaIndex];
          if (notRef(enumSchema)) {
            enumSchema.enum = uniq(enumValues);
          }
          schema[kind] = schema[kind].filter(
            (item, index) => index === enumSchemaIndex || isRef(item),
          );
        }
        const otherTypes = schema[kind].filter(
          (item) => !isNullSchema(spec, item),
        );
        const [only] = otherTypes;
        const droppedNull = otherTypes.length !== schema[kind].length;
        const collapsed =
          only !== undefined && otherTypes.length === 1
            ? collapse(only, droppedNull)
            : undefined;
        if (collapsed) {
          // Cleared first: the branch may be a union of the same kind.
          delete schema[kind];
          Object.assign(schema, collapsed);
          continue;
        }

        schema['x-varients'] = findVarients(spec, schema[kind]);
      } else {
        delete schema[kind];
      }
    }
  }
}

/**
 * What a union of one branch means, with the union's null folded into the
 * branch's type; undefined when null cannot fold in. A $ref, a union (its
 * type was removed when it was normalized) and an untyped branch (a const, an
 * empty schema) have no type to say "or null", so a union of that branch and
 * null stays a union.
 */
function collapse(
  branch: SchemaObject | ReferenceObject,
  droppedNull: boolean,
): SchemaObject | ReferenceObject | undefined {
  if (!droppedNull) {
    return branch;
  }
  if (isRef(branch) || coerceTypes(branch).length === 0) {
    return undefined;
  }
  const types: SchemaObjectType[] = [...coerceTypes(branch, false), 'null'];
  return { ...branch, type: uniq(types) };
}

// allOf is a conjunction, so a value must carry every part's required
// properties; lodash's default merge would overwrite the arrays by index.
function unionRequired(target: unknown, source: unknown, key: string) {
  if (key === 'required' && Array.isArray(target) && Array.isArray(source)) {
    return uniq([...target, ...source]);
  }
  return undefined;
}

export function normalizeSchemas(): IRPlugin {
  return {
    name: 'normalize-schemas',
    process({ spec }) {
      for (const [name, schema] of Object.entries(spec.components.schemas)) {
        normalizeSchemaObjects(spec, [schema], {
          owner: `#/components/schemas/${name}`,
          merging: [],
          enclosing: new Set(),
        });
      }
    },
  };
}
