import type {
  HeaderObject,
  OpenAPIObject,
  ParameterObject,
  PathItemObject,
  ReferenceObject,
  RequestBodyObject,
  SchemaObject,
} from 'openapi3-ts/oas31';

import { pointerTokens, valueAtPointer } from './json-pointer.ts';
import type {
  OpenAPIDocument,
  OpenAPISecuritySchemeObject,
} from './security.ts';
import { isEmpty } from './utils.ts';

export function isRef(obj: unknown): obj is ReferenceObject {
  return typeof obj === 'object' && obj !== null && '$ref' in obj;
}
export function notRef(obj: unknown): obj is SchemaObject {
  return !isRef(obj);
}

export function cleanRef(ref: string): string {
  return ref.replace(/^#\//, '');
}

export function parseRef(ref: string): {
  model: string;
  namespace: string | undefined;
  path: string;
} {
  const parts = ref.split('/');
  // A segment is missing when `properties` leads the ref; join() writes it as ''.
  const names: (string | undefined)[] = [parts.pop()];
  while (parts.lastIndexOf('properties') !== -1) {
    parts.splice(parts.lastIndexOf('properties'), 1);
    names.push(parts.pop());
  }
  const namespace = parts.pop();
  return {
    model: names.reverse().join(' '),
    namespace,
    path: cleanRef(parts.join('/')),
  };
}

export function resolveRef<
  T extends
    | SchemaObject
    | HeaderObject
    | ParameterObject
    | PathItemObject
    | ReferenceObject
    | RequestBodyObject
    | OpenAPISecuritySchemeObject = SchemaObject,
>(
  spec: OpenAPIObject | OpenAPIDocument,
  maybeRef: NoInfer<T> | ReferenceObject,
): T {
  if (isRef(maybeRef)) {
    return followRef<T>(spec, maybeRef.$ref);
  }
  return maybeRef;
}

export function followRef<
  T extends
    | SchemaObject
    | HeaderObject
    | ParameterObject
    | PathItemObject
    | ReferenceObject
    | RequestBodyObject
    | OpenAPISecuritySchemeObject = SchemaObject,
>(spec: unknown, ref: string): Exclude<T, ReferenceObject> {
  const followed = [ref];
  let entry = valueAtRef<T>(spec, ref);
  while (isRef(entry)) {
    const next = entry.$ref;
    const repeated = followed.indexOf(next);
    if (repeated !== -1) {
      throw new Error(
        `Circular $ref ${[...followed.slice(repeated), next].join(' -> ')}: each reference points at the next, so none resolves to a value.`,
      );
    }
    followed.push(next);
    entry = valueAtRef<T>(spec, next);
  }
  return entry;
}

/** What a document holds where a `T` can stand: the `T`, or a reference to it. */
type Entry<T> = Exclude<T, ReferenceObject> | ReferenceObject;

/** Whether the document holds a value; that it is a `T` is the document's word. */
function isEntry<T>(value: unknown): value is Entry<T> {
  return value !== undefined;
}

function valueAtRef<T>(spec: unknown, ref: string): Entry<T> {
  const entry = valueAtPointer(spec, pointerTokens(cleanRef(ref)));
  if (!isEntry<T>(entry)) {
    throw new Error(
      `Unresolved $ref ${ref}: the document defines nothing there.`,
    );
  }
  return entry;
}

/** What `maybeRef` points at, one step along its chain, so it can be a reference too. */
export function tapRef<
  T extends
    | SchemaObject
    | HeaderObject
    | ParameterObject
    | ReferenceObject
    | RequestBodyObject = SchemaObject,
>(
  spec: OpenAPIObject | OpenAPIDocument,
  maybeRef: NoInfer<T> | ReferenceObject,
): T | ReferenceObject {
  if (isRef(maybeRef)) {
    return valueAtRef<T>(spec, maybeRef.$ref);
  }
  return maybeRef;
}

export function distillRef<
  T extends
    | SchemaObject
    | HeaderObject
    | ParameterObject
    | ReferenceObject
    | RequestBodyObject = SchemaObject,
>(
  spec: OpenAPIObject | OpenAPIDocument,
  maybeRef: NoInfer<T> | ReferenceObject,
): T {
  const def = resolveRef<T>(spec, maybeRef);
  // A document can hold null or a boolean schema where the reference points.
  if (typeof def !== 'object' || isEmpty(def)) {
    return def;
  }

  if ('properties' in def) {
    def.properties ??= {};
    for (const key in def.properties) {
      const prop = def.properties[key];
      if (isRef(prop)) {
        def.properties[key] = distillRef(spec, prop);
      }
    }
  }
  if ('items' in def) {
    if (isRef(def.items)) {
      def.items = distillRef(spec, def.items);
    }
  }
  if ('allOf' in def && !isEmpty(def.allOf)) {
    def.allOf = def.allOf.map((item) => {
      if (isRef(item)) {
        return distillRef(spec, item);
      }
      return item;
    });
  }
  if ('oneOf' in def && !isEmpty(def.oneOf)) {
    def.oneOf = def.oneOf.map((item) => {
      if (isRef(item)) {
        return distillRef(spec, item);
      }
      return item;
    });
  }
  if ('anyOf' in def && !isEmpty(def.anyOf)) {
    def.anyOf = def.anyOf.map((item) => {
      if (isRef(item)) {
        return distillRef(spec, item);
      }
      return item;
    });
  }

  return def;
}
