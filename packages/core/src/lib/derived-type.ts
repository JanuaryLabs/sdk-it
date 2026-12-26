import type { SchemaObject, SchemaObjectType } from 'openapi3-ts/oas31';

// Kept apart from deriver.ts so reading derived types never loads the TypeScript compiler.
export const deriveSymbol: unique symbol = Symbol.for('serialize');
export const $types: unique symbol = Symbol.for('types');

interface Derived {
  readonly [deriveSymbol]: true;
  /** Whether the property that holds the value can be left out. */
  optional: boolean;
}

/**
 * A type by its name: a JSON Schema type, a `#/components/schemas/` reference,
 * or TypeScript's own name for a type JSON Schema has none for. No name is any
 * or unknown.
 */
export interface DerivedName extends Derived {
  kind?: never;
  [$types]: [name?: string];
}

export type DerivedLiteral = Derived & { kind: 'literal' } & (
    | { value: string; [$types]: ['string'] }
    | { value: number; [$types]: ['number'] }
    | { value: boolean; [$types]: ['boolean'] }
  );

export interface DerivedDate extends Derived {
  kind: 'date';
  [$types]: ['string'];
}

/** A type no value has, or one JSON.stringify writes nothing for. */
export interface DerivedNever extends Derived {
  kind: 'never';
  [$types]: [];
}

/** A type that is written as a given JSON Schema. */
export interface DerivedSchema extends Derived {
  kind: 'schema';
  [$types]: [SchemaObject];
}

export interface DerivedObject extends Derived {
  kind: 'object';
  [$types]: [DerivedProps];
}

export interface DerivedRecord extends Derived {
  kind: 'record';
  [$types]: [DerivedType];
}

export interface DerivedArray extends Derived {
  kind: 'array';
  /** The item type; 'any' when the checker names none. */
  [$types]: [DerivedValue | 'any'];
}

export interface DerivedUnion extends Derived {
  kind: 'union';
  [$types]: DerivedValue[];
}

export interface DerivedIntersection extends Derived {
  kind: 'intersection';
  [$types]: DerivedType[];
}

/** What a TypeScript type derives to. */
export type DerivedType =
  | DerivedName
  | DerivedLiteral
  | DerivedDate
  | DerivedNever
  | DerivedSchema
  | DerivedObject
  | DerivedRecord
  | DerivedArray
  | DerivedUnion
  | DerivedIntersection;

/** The properties of an object, by name. */
export interface DerivedProps {
  [name: string]: DerivedValue;
}

/**
 * What an expression derives to: its type, the properties of an object
 * literal, or null for a name the checker does not know.
 */
export type DerivedValue = DerivedType | DerivedProps | null;

/** A body a response analyzer names itself, such as the text a stream sends. */
export interface PrimitiveBody {
  kind: 'primitive';
  optional: boolean;
  [$types]: [SchemaObjectType];
}
