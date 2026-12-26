import type { ReferenceObject, SchemaObject } from 'openapi3-ts/oas31';

import { isEmpty, isRef, parseRef, pascalcase } from '@sdk-it/core';

import type { IR } from './types.ts';

export function getRefUsage(
  spec: IR,
  schemaName: string,
  list: string[] = [],
): string[] {
  /** Whether `schema` uses the component; an object gives the property that does, or `''` when none does. */
  const checkSchema = (
    schema: SchemaObject | ReferenceObject,
    withRefCheck = false,
  ): string | boolean => {
    if (isRef(schema)) {
      if (!withRefCheck) return false;
      const { model } = parseRef(schema.$ref);
      return model === schemaName;
    }
    if (!isEmpty(schema.oneOf)) {
      return schema.oneOf.some((it) => isUsedBy(it, true));
    }
    if (schema.type === 'array' && schema.items) {
      if (isRef(schema.items)) {
        return checkSchema(schema.items, withRefCheck);
      }
      if (schema.items.oneOf) {
        return schema.items.oneOf.some((it) => isUsedBy(it, true));
      }
      return checkSchema(schema.items, withRefCheck);
    }

    if (schema.type === 'object') {
      const properties = schema.properties;
      if (!isEmpty(properties)) {
        let propertyName = '';
        for (const [key, it] of Object.entries(properties)) {
          if (isUsedBy(it, false)) {
            propertyName = key;
          }
        }
        return propertyName;
      }
    }
    return false;
  };
  const isUsedBy = (
    schema: SchemaObject | ReferenceObject,
    withRefCheck: boolean,
  ): boolean => {
    const usage = checkSchema(schema, withRefCheck);
    return usage !== false && usage !== '';
  };

  for (const [key, value] of Object.entries(spec.components.schemas)) {
    const usage = checkSchema(value);
    if (usage === true) {
      list.push(pascalcase(key));
    } else if (usage !== false && usage !== '') {
      list.push(pascalcase(`${key} ${usage}`));
    }
  }

  return list;
}
