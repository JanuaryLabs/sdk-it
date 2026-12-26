import {
  type CallExpression,
  type ClassDeclaration,
  type Expression,
  type NewExpression,
  type Node,
  NodeFlags,
  type ObjectLiteralExpression,
  type PropertyName,
  type SatisfiesExpression,
  type ShorthandPropertyAssignment,
  SyntaxKind,
} from '@typescript/native/ast';
import {
  findAncestor,
  isArrayLiteralExpression,
  isArrowFunction,
  isAsExpression,
  isAwaitExpression,
  isBinaryExpression,
  isBlock,
  isCallExpression,
  isClassDeclaration,
  isClassLikeDeclaration,
  isConditionalExpression,
  isConstTypeReference,
  isExpression,
  isFunctionExpression,
  isFunctionLikeDeclaration,
  isIdentifier,
  isNewExpression,
  isNoSubstitutionTemplateLiteral,
  isNonNullExpression,
  isNumericLiteral,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isPropertyDeclaration,
  isReturnStatement,
  isSatisfiesExpression,
  isShorthandPropertyAssignment,
  isSpreadElement,
  isStringLiteral,
  isTaggedTemplateExpression,
  isTemplateExpression,
  isTypeAssertion,
  isVariableDeclaration,
  isVariableDeclarationList,
} from '@typescript/native/ast/is';
import {
  CheckFlags,
  type Checker,
  IndexKind,
  ObjectFlags,
  SymbolFlags,
  type Symbol as TsSymbol,
  type Type,
  TypeFlags,
  TypeFormatFlags,
  type TypeParameter,
} from '@typescript/native/sync';
import { hash } from 'node:crypto';
import type { SchemaObject } from 'openapi3-ts/oas31';

import {
  $types,
  type DerivedLiteral,
  type DerivedProps,
  type DerivedSchema,
  type DerivedType,
  type DerivedUnion,
  type DerivedValue,
  deriveSymbol,
} from './derived-type.ts';
import {
  OuterExpressionKinds,
  skipOuterExpressions,
} from './outer-expressions.ts';
import { toSchema } from './paths.ts';
import type { ModuleExportDeclaration } from './response-analyzer.ts';
import type { ThrownBinding } from './thrown.ts';
import { sortObjectKeys } from './utils.ts';

/** What each component name derives to: a type, or the members of an interface or a class. */
type Collector = Record<string, DerivedType | DerivedProps>;

/** Resolves a module export as the analyzed app would import it. */
export interface ModuleExportResolver {
  resolve(declaration: ModuleExportDeclaration): TsSymbol | undefined;
}

/** The interface that declares every zod schema method (describe, meta, optional). */
const zodType: ModuleExportDeclaration = {
  kind: 'export',
  module: 'zod',
  name: 'ZodType',
};

interface ZodMetadata {
  description: string | undefined;
  deprecated: boolean | undefined;
}

/**
 * The zod schema methods whose JSON Schema keeps the inner schema's metadata
 * on the property (probed with z.toJSONSchema, zod 4.6.7): each writes its
 * inner schema's description, so a describe() before one still describes
 * the property. Any other method (array, transform, nullable) moves it.
 */
const zodTransparentWrappers: ReadonlySet<string> = new Set([
  'optional',
  'exactOptional',
  'nonoptional',
  'default',
  'prefault',
  'readonly',
  'catch',
]);

/** The length past which a component name is cut and hashed, so a generator's file name for it fits a file system's limit. */
const maxComponentNameLength = 64;

/**
 * How literal values met while serializing collapse to their base type.
 * - none: keep every literal (top-level response objects).
 * - values: array items are representative, so literals read straight off an
 *   item's initializer collapse while declared literal types and
 *   property-level `as const` values keep their literals.
 * - all: const-asserted tuples collapse every literal.
 */
type LiteralWidening = 'none' | 'values' | 'all';

/** JSON.stringify writes a Set or a Map as {}, whatever it holds. */
const emptyObject: SchemaObject = {
  type: 'object',
  properties: {},
  required: [],
  additionalProperties: false,
};

/** The JSON Schema each of these types stands for, under any mappings a caller adds. */
const defaultTypes: Readonly<Record<string, SchemaObject>> = {
  Set: emptyObject,
  ReadonlySet: emptyObject,
  Map: emptyObject,
  ReadonlyMap: emptyObject,
  Readable: {},
  ReadableStream: {},
  DateConstructor: { type: 'string' },
  ArrayBufferConstructor: {},
  SharedArrayBufferConstructor: {},
  Int8ArrayConstructor: {},
  Uint8Array: {},
};

interface TraceContext {
  file?: string;
  operation?: string;
}

/**
 * What a component name stands for: one declaration (an interface, a class or
 * a recursive type alias), or an instantiation of a generic interface or of a
 * recursive generic type alias that is named after its type arguments.
 */
type ComponentOwner =
  | { kind: 'declaration'; symbol: TsSymbol }
  | { kind: 'instantiation'; type: Type; target: TsSymbol };

function declarationOf(symbol: TsSymbol | undefined): Node | undefined {
  return (symbol?.valueDeclaration ?? symbol?.declarations[0])?.resolve();
}

export function nodeLocation(node: Node): string | undefined {
  try {
    const sourceFile = node.getSourceFile();
    const { line, character } = sourceFile.getLineAndCharacterOfPosition(
      node.getStart(),
    );
    return `${sourceFile.fileName}:${line + 1}:${character + 1}`;
  } catch {
    return undefined;
  }
}

/**
 * The expressions a function body returns, or undefined when one of its
 * returns gives nothing. A nested function or class answers its own caller.
 */
function returnedExpressions(body: Node): Expression[] | undefined {
  if (!isBlock(body)) {
    return isExpression(body) ? [body] : undefined;
  }
  const returned: (Expression | undefined)[] = [];
  const visit = (node: Node): void => {
    if (isFunctionLikeDeclaration(node) || isClassLikeDeclaration(node)) {
      return;
    }
    if (isReturnStatement(node)) {
      returned.push(node.expression);
      return;
    }
    node.forEachChild(visit);
  };
  body.forEachChild(visit);
  return returned.length > 0 &&
    returned.every((expression) => expression !== undefined)
    ? returned
    : undefined;
}

/** The symbol `node` names, through an import alias to the declaration it imports. */
export function referencedSymbol(
  node: Node,
  checker: Checker,
): TsSymbol | undefined {
  return aliasTarget(checker.getSymbolAtLocation(node), checker);
}

/**
 * The key JSON.stringify writes for a property name, as the checker names
 * the property: `'content-type'` is content-type, `0x10` is 16, and a
 * computed key of a literal type is its value. A computed key of no literal
 * type is the checker's `__computed`, a key that is a symbol is
 * `__@<name>@<id>`, and a private name is `__#<id>@#<name>`; TypeScript
 * escapes a key the source spells with a leading __ to ___, so an escaped
 * name that starts with __ alone is one of those, and JSON writes no key
 * for it.
 */
export function propertyKey(
  name: PropertyName,
  checker: Checker,
): string | undefined {
  const symbol = checker.getSymbolAtLocation(name);
  if (
    !symbol ||
    (symbol.escapedName.startsWith('__') &&
      !symbol.escapedName.startsWith('___'))
  ) {
    return undefined;
  }
  return symbol.name;
}

/** `symbol`, through an import alias to the declaration it imports. */
function aliasTarget(
  symbol: TsSymbol | undefined,
  checker: Checker,
): TsSymbol | undefined {
  return symbol && symbol.flags & SymbolFlags.Alias
    ? checker.getAliasedSymbol(symbol)
    : symbol;
}

/** A union of serialized values. */
function serializeUnion(
  types: DerivedValue[],
  optional: boolean,
): DerivedUnion {
  return {
    [deriveSymbol]: true,
    kind: 'union',
    optional,
    [$types]: types,
  };
}

/** A literal value, serialized as a literal type of it serializes. */
function serializeLiteral(value: string | number | boolean): DerivedLiteral {
  const literal: Pick<
    DerivedLiteral,
    typeof deriveSymbol | 'optional' | 'kind'
  > = { [deriveSymbol]: true, optional: false, kind: 'literal' };
  if (typeof value === 'string') {
    return { ...literal, value, [$types]: ['string'] };
  }
  if (typeof value === 'number') {
    return { ...literal, value, [$types]: ['number'] };
  }
  return { ...literal, value, [$types]: ['boolean'] };
}

/**
 * A response whose type the checker could not resolve, such as one read from a
 * module that does not exist. Its schema would be any, so derivation stops.
 */
export class UnresolvedTypeError extends Error {
  readonly operation: string | undefined;
  readonly location: string | undefined;
  constructor(operation: string | undefined, location: string | undefined) {
    super(
      `${operation === undefined ? '' : `${operation}: `}the response${location === undefined ? '' : ` at ${location}`} has a type that does not resolve, so its schema would be any`,
    );
    this.name = 'UnresolvedTypeError';
    this.operation = operation;
    this.location = location;
  }
}

export class TypeDeriver {
  public readonly collector: Collector = {};
  public readonly checker: Checker;
  readonly #types: Readonly<Record<string, SchemaObject>>;
  private trace: TraceContext = {};
  private readonly activeAliases = new Map<Type, boolean>();
  /** The component name of each generic interface instantiation, by type id. */
  private readonly instantiationNames = new Map<number, string>();
  /** What each component name stands for, so two declarations never share one. */
  readonly #owners = new Map<string, ComponentOwner>();
  /** The functions whose returns are being read, so a recursive call is read by its type. */
  readonly #following = new Set<Node>();
  /**
   * The argument each parameter of a followed generic function is bound to,
   * by the parameter's symbol id, with whether the caller read only flows.
   */
  readonly #arguments = new Map<
    number,
    { argument: Expression; strict: boolean }
  >();
  /** The ids of the members the global Error declares (name, message, stack, cause). */
  readonly #errorMembers: ReadonlySet<number>;
  /** The name of each method zod's ZodType declares, by its symbol id; empty when the program loads no zod. */
  readonly #zodMethods: ReadonlyMap<number, string>;
  /**
   * `exports` resolves zod's own declarations from the analyzed program, so a
   * call is zod's by the symbol it resolves to, never by its name or path.
   * `types`: a TypeScript type name and the JSON Schema written in its place, added onto the defaults.
   */
  constructor(
    checker: Checker,
    exports: ModuleExportResolver,
    types?: Readonly<Record<string, SchemaObject>>,
  ) {
    this.checker = checker;
    this.#types = { ...defaultTypes, ...types };
    const error = checker.resolveName(
      'Error',
      SymbolFlags.Type,
      undefined,
      false,
    );
    this.#errorMembers = new Set(
      error
        ? checker
            .getPropertiesOfType(checker.getDeclaredTypeOfSymbol(error))
            .map(({ id }) => id)
        : [],
    );
    const zod = exports.resolve(zodType);
    this.#zodMethods = new Map(
      zod
        ? checker
            .getPropertiesOfType(checker.getDeclaredTypeOfSymbol(zod))
            .flatMap((method) =>
              checker
                .getRootSymbols(method)
                .map(({ id }): [number, string] => [id, method.name]),
            )
        : [],
    );
  }

  /**
   * `value` with what the backend documents on `property`: its JSDoc text as
   * `description` and its `@deprecated` tag as `deprecated`. A mapped
   * property (Pick, Partial, z.infer) or one merged from several declarations
   * reads its root symbols, as spec's annotationsOf reads layers: the nearest
   * description wins and a deprecated root deprecates it. A zod shape
   * property's own metadata (`describe()`, `meta()`) wins over its JSDoc,
   * since it is what `z.toJSONSchema` writes for the schema.
   */
  #documented(property: TsSymbol, value: DerivedType): DerivedType {
    const roots = this.checker.getRootSymbols(property);
    const zod = roots.map((root) => this.#zodMetadata(root));
    const description =
      zod.find((metadata) => metadata.description !== undefined)?.description ??
      roots
        .map((root) => this.checker.getDocumentationCommentOfSymbol(root))
        .find((text) => text !== '');
    const deprecated =
      zod.find((metadata) => metadata.deprecated !== undefined)?.deprecated ??
      roots.some((root) =>
        this.checker
          .getJsDocTagsOfSymbol(root)
          .some((tag) => tag.name === 'deprecated'),
      );
    if (description === undefined && !deprecated) {
      return value;
    }
    return {
      [deriveSymbol]: true,
      kind: 'schema',
      optional: value.optional,
      [$types]: [
        {
          ...toSchema(value),
          ...(description !== undefined && { description }),
          ...(deprecated && { deprecated }),
        },
      ],
    };
  }

  /**
   * What a zod shape property's schema registers in zod's metadata: the
   * `describe()` and `meta()` calls of its initializer's chain, read through
   * the zod wrappers whose JSON Schema keeps the inner schema's metadata
   * (`z.toJSONSchema` writes `z.string().describe('x').optional()` as
   * `{ type: 'string', description: 'x' }`). A later call replaces an
   * earlier one's value, as zod's registry does, so the outermost wins.
   */
  #zodMetadata(root: TsSymbol): ZodMetadata {
    const declaration = root.valueDeclaration?.resolve();
    let expression = declaration && this.#shapeSchema(declaration);
    const metadata: ZodMetadata = {
      description: undefined,
      deprecated: undefined,
    };
    while (expression) {
      expression = skipOuterExpressions(expression);
      if (isIdentifier(expression)) {
        expression = this.#constInitializer(
          this.checker.getSymbolAtLocation(expression),
        );
        continue;
      }
      if (
        !isCallExpression(expression) ||
        !isPropertyAccessExpression(expression.expression)
      ) {
        break;
      }
      const method = this.#zodMethod(expression);
      const [argument] = expression.arguments;
      if (method === 'describe' && argument) {
        metadata.description ??= this.#zodString(
          this.checker.getTypeAtLocation(argument),
          argument,
          '.describe() argument',
        );
      } else if (method === 'meta' && argument) {
        const description = this.#zodMetaField(argument, 'description');
        const deprecated = this.#zodMetaField(argument, 'deprecated');
        metadata.description ??=
          description &&
          this.#zodString(
            description.type,
            description.site,
            '.meta() description',
          );
        metadata.deprecated ??=
          deprecated &&
          this.#zodBoolean(
            deprecated.type,
            deprecated.site,
            '.meta() deprecated',
          );
      } else if (method === undefined || !zodTransparentWrappers.has(method)) {
        break;
      }
      expression = expression.expression.expression;
    }
    return metadata;
  }

  /** The schema a shape property's declaration gives, by value or by shorthand. */
  #shapeSchema(declaration: Node): Expression | undefined {
    if (isPropertyAssignment(declaration)) {
      return declaration.initializer;
    }
    if (isShorthandPropertyAssignment(declaration)) {
      return this.#constInitializer(
        this.checker.getShorthandAssignmentValueSymbol(declaration),
      );
    }
    return undefined;
  }

  #constInitializer(binding: TsSymbol | undefined): Expression | undefined {
    const declaration = aliasTarget(
      binding,
      this.checker,
    )?.valueDeclaration?.resolve();
    return declaration &&
      isVariableDeclaration(declaration) &&
      isVariableDeclarationList(declaration.parent) &&
      declaration.parent.flags & NodeFlags.Const
      ? declaration.initializer
      : undefined;
  }

  /**
   * The name of the zod schema method `call` resolves to: a member of zod's
   * ZodType, by the symbol of the signature the checker resolves for the call.
   */
  #zodMethod(call: CallExpression): string | undefined {
    const declaration = this.checker
      .getResolvedSignature(call)
      .declaration?.resolve();
    return (
      declaration &&
      this.#zodMethods.get(this.checker.getSymbolOfDeclaration(declaration).id)
    );
  }

  /**
   * The type of `name` in a `meta()` argument, when the argument has it: an
   * object literal's property is read at its initializer, so `'x'` keeps its
   * literal type, which the argument's contextual type (`string`) widens.
   */
  #zodMetaField(
    argument: Expression,
    name: 'description' | 'deprecated',
  ): { type: Type; site: Node } | undefined {
    if (isObjectLiteralExpression(argument)) {
      const property = argument.properties
        .filter(isPropertyAssignment)
        .find(
          (member) => isIdentifier(member.name) && member.name.text === name,
        );
      return (
        property && {
          type: this.checker.getTypeAtLocation(property.initializer),
          site: property.initializer,
        }
      );
    }
    const property = this.checker.getPropertyOfType(
      this.checker.getTypeAtLocation(argument),
      name,
    );
    return (
      property && {
        type: this.checker.getTypeOfSymbol(property),
        site: argument,
      }
    );
  }

  /** The one string literal `type` is, else analysis fails naming the site. */
  #zodString(type: Type, site: Node, what: string): string {
    if (type.isStringLiteralType()) {
      return type.value;
    }
    throw this.#zodUnknown(type, site, what, 'string');
  }

  /** The one boolean literal `type` is, else analysis fails naming the site. */
  #zodBoolean(type: Type, site: Node, what: string): boolean {
    if (type.isBooleanLiteralType()) {
      return type.value;
    }
    throw this.#zodUnknown(type, site, what, 'boolean');
  }

  #zodUnknown(type: Type, site: Node, what: string, kind: string): Error {
    const location = nodeLocation(site);
    return new Error(
      `${this.#operationPrefix()}zod's ${what}${location === undefined ? '' : ` at ${location}`} is ${this.checker.typeToString(type, undefined, TypeFormatFlags.NoTruncation)}, not one ${kind} literal, so the document cannot carry it; pass a ${kind} literal or an as const value.`,
    );
  }

  /** The derived form of a mapped type: its schema, written as given. */
  #mapped(schema: SchemaObject): DerivedSchema {
    return {
      [deriveSymbol]: true,
      kind: 'schema',
      optional: false,
      [$types]: [schema],
    };
  }

  setTrace(ctx: { file?: string; operation?: string }): void {
    this.trace = { ...ctx };
  }

  /** The operation under analysis, as a message starts with it. */
  #operationPrefix(): string {
    const { operation } = this.trace;
    return operation === undefined ? '' : `${operation}: `;
  }

  /**
   * Whether `type` intersects plain object types only, which TypeScript
   * reads as one object with every member's properties: an allOf of closed
   * objects would admit no value. A class instance (its JSON is what toJSON
   * gives), a function or a primitive brand (string & { __brand }) keeps the
   * intersection.
   */
  private intersectsObjects(type: Type): boolean {
    return (
      type.isIntersectionType() &&
      type
        .getTypes()
        .every(
          (member) =>
            member.isObjectType() &&
            (member.objectFlags & ObjectFlags.Class) === 0 &&
            member.getCallSignatures().length === 0,
        )
    );
  }

  /**
   * A function or class value: JSON.stringify drops it as a member and writes
   * nothing for it alone. An optional one (`fn?: () => void`) is a union with
   * undefined and is dropped the same way.
   */
  private hasNoJsonForm(type: Type): boolean {
    if (type.isUnionType()) {
      return type
        .getTypes()
        .every(
          (member) =>
            (member.flags & TypeFlags.Undefined) !== 0 ||
            this.hasNoJsonForm(member),
        );
    }
    return (
      type.getCallSignatures().length > 0 ||
      type.getConstructSignatures().length > 0
    );
  }

  /**
   * A member keyed by a symbol, such as [Symbol.toStringTag], which
   * JSON.stringify skips. TypeScript names it __@<name>@<id>, and escapes a
   * string key that starts with __ to ___, so the prefix is exact.
   */
  private keyedBySymbol(property: TsSymbol): boolean {
    return property.escapedName.startsWith('__@');
  }

  /**
   * A member the global Error declares (name, message, stack, cause), which
   * JSON.stringify never writes: the Error constructor defines message and
   * cause as non-enumerable own properties, and name and stack are not own
   * enumerable ones either. A subclass that declares such a member again
   * gets its own symbol, and its field is written.
   */
  private declaredByError(property: TsSymbol): boolean {
    return this.#errorMembers.has(property.id);
  }

  /** Whether JSON.stringify writes a member: not one keyed by a symbol, holding a function, or declared by Error. */
  private writesMember(property: TsSymbol): boolean {
    return (
      !this.keyedBySymbol(property) &&
      !this.declaredByError(property) &&
      !this.hasNoJsonForm(this.checker.getTypeOfSymbol(property))
    );
  }

  /**
   * Whether a type names a type parameter, as the type of `this.field` does in
   * the body of a generic class: such a type is the declaration's, and only
   * an instantiation of it says what the value is.
   */
  private mentionsTypeVariable(type: Type, seen = new Set<number>()): boolean {
    if (seen.has(type.id)) {
      return false;
    }
    seen.add(type.id);
    if (type.flags & (TypeFlags.InstantiableNonPrimitive | TypeFlags.Index)) {
      return true;
    }
    if (type.isUnionType() || type.isIntersectionType()) {
      return type
        .getTypes()
        .some((member) => this.mentionsTypeVariable(member, seen));
    }
    if (!type.isObjectType()) {
      return false;
    }
    const typeArguments = [
      ...type.getAliasTypeArguments(),
      ...(type.isTypeReference() ? this.checker.getTypeArguments(type) : []),
    ];
    if (typeArguments.length > 0) {
      return typeArguments.some((argument) =>
        this.mentionsTypeVariable(argument, seen),
      );
    }
    return (
      (type.objectFlags & ObjectFlags.Anonymous) !== 0 &&
      this.checker
        .getPropertiesOfType(type)
        .some((property) =>
          this.mentionsTypeVariable(
            this.checker.getTypeOfSymbol(property),
            seen,
          ),
        )
    );
  }

  /**
   * Whether `type` names `variable`, read as {@link mentionsTypeVariable}
   * reads a type, and through an anonymous type's call signatures.
   */
  private namesType(
    type: Type,
    variable: Type,
    seen = new Set<number>(),
  ): boolean {
    if (type.id === variable.id) {
      return true;
    }
    if (seen.has(type.id)) {
      return false;
    }
    seen.add(type.id);
    if (type.isUnionType() || type.isIntersectionType()) {
      return type
        .getTypes()
        .some((member) => this.namesType(member, variable, seen));
    }
    if (!type.isObjectType()) {
      return false;
    }
    const typeArguments = [
      ...type.getAliasTypeArguments(),
      ...(type.isTypeReference() ? this.checker.getTypeArguments(type) : []),
    ];
    if (typeArguments.length > 0) {
      return typeArguments.some((argument) =>
        this.namesType(argument, variable, seen),
      );
    }
    if ((type.objectFlags & ObjectFlags.Anonymous) === 0) {
      return false;
    }
    return (
      this.checker
        .getPropertiesOfType(type)
        .some((property) =>
          this.namesType(
            this.checker.getTypeOfSymbol(property),
            variable,
            seen,
          ),
        ) ||
      type
        .getCallSignatures()
        .some(
          (signature) =>
            this.namesType(
              this.checker.getReturnTypeOfSignature(signature),
              variable,
              seen,
            ) ||
            signature
              .getParameters()
              .some((parameter) =>
                this.namesType(
                  this.checker.getTypeOfSymbol(parameter),
                  variable,
                  seen,
                ),
              ),
        )
    );
  }

  /**
   * Whether `expression` is a const assertion's list of values (`['a', 'b'] as
   * const`), directly or through const bindings. Such a list's literals
   * collapse to their base types; a declared tuple of literals
   * (`readonly ['a', 'b']`) is the same type object, so only the expression
   * tells them apart.
   */
  private listsConstExpression(
    node: Expression,
    seen = new Set<TsSymbol>(),
  ): boolean {
    const expression = skipOuterExpressions(
      node,
      OuterExpressionKinds.Parentheses,
    );
    if (this.isConstAsserted(expression)) {
      return (
        (isAsExpression(expression) || isTypeAssertion(expression)) &&
        isArrayLiteralExpression(
          skipOuterExpressions(
            expression.expression,
            OuterExpressionKinds.Parentheses,
          ),
        )
      );
    }
    return (
      isIdentifier(expression) &&
      this.bindsConstList(this.checker.getSymbolAtLocation(expression), seen)
    );
  }

  /**
   * Whether `binding`, through an import, is a const whose initializer
   * {@link listsConstExpression lists const values}.
   */
  private bindsConstList(
    binding: TsSymbol | undefined,
    seen = new Set<TsSymbol>(),
  ): boolean {
    const symbol = aliasTarget(binding, this.checker);
    const declaration = symbol?.valueDeclaration?.resolve();
    if (
      !symbol ||
      seen.has(symbol) ||
      !declaration ||
      !isVariableDeclaration(declaration) ||
      !isVariableDeclarationList(declaration.parent) ||
      !(declaration.parent.flags & NodeFlags.Const) ||
      !declaration.initializer
    ) {
      return false;
    }
    seen.add(symbol);
    return this.listsConstExpression(declaration.initializer, seen);
  }

  /**
   * A method called on a union receiver, such as `reading.toJSON()` on
   * `Recommendation | NoRecommendation`, returns what the member it runs on
   * returns. The checker reduces those returns to a common supertype, which
   * drops each member's own fields, so each member's return is read instead.
   * An undefined or null member, which only an optional call (`?.`) allows,
   * returns nothing. Only a method with one signature and no type parameters
   * returns the same whatever the arguments; for any other, the checker's
   * resolution of the call stands.
   */
  private serializeUnionReceiverCall(
    node: CallExpression,
  ): DerivedUnion | undefined {
    if (!isPropertyAccessExpression(node.expression)) {
      return undefined;
    }
    const receiver = this.checker.getTypeAtLocation(
      this.binding(node.expression.expression)?.argument ??
        node.expression.expression,
    );
    if (!receiver.isUnionType() || this.mentionsTypeVariable(receiver)) {
      return undefined;
    }
    let optional = false;
    const returns = new Map<number, Type>();
    for (const member of receiver.getTypes()) {
      if (member.flags & (TypeFlags.Undefined | TypeFlags.Null)) {
        optional = true;
        continue;
      }
      const method = this.checker.getPropertyOfType(
        member,
        node.expression.name.text,
      );
      const signatures = method
        ? this.checker.getTypeOfSymbol(method).getCallSignatures()
        : [];
      const signature = signatures.length === 1 ? signatures[0] : undefined;
      if (!signature || signature.getTypeParameters().length > 0) {
        return undefined;
      }
      const returned = this.checker.getReturnTypeOfSignature(signature);
      returns.set(returned.id, returned);
    }
    return serializeUnion(
      [...returns.values()].map((returned) => this.serializeType(returned)),
      optional,
    );
  }

  /**
   * What `expression` serializes to when its value can be followed: each
   * branch of a conditional, the values a called function of the program
   * returns, a method on a union receiver, or the initializer of a const it
   * names. TypeScript merges object literals that widen to one type, so
   * only the expressions keep each literal. Undefined when no flow is
   * followed, and the expression's type stands. `strict` holds in a
   * followed generic body, where every nested value must be a flow too,
   * since anything else is typed by unbound type parameters; a parameter
   * bound to the call's argument reads that argument.
   */
  private flowValue(
    expression: Expression,
    strict: boolean,
  ): DerivedValue | undefined {
    const value = skipOuterExpressions(
      expression,
      OuterExpressionKinds.Parentheses,
    );
    if (isConditionalExpression(value)) {
      const branches = [value.whenTrue, value.whenFalse].map((branch) =>
        strict ? this.flowValue(branch, true) : this.serializeNode(branch),
      );
      return branches.every((branch) => branch !== undefined)
        ? serializeUnion(branches, false)
        : undefined;
    }
    if (isCallExpression(value)) {
      return (
        this.serializeUnionReceiverCall(value) ??
        this.serializeReturnedValues(value, strict) ??
        this.serializeCallbackReturns(value, strict)
      );
    }
    if (!isIdentifier(value)) {
      return undefined;
    }
    const binding = this.binding(value);
    if (!binding) {
      return this.flowOfBinding(
        this.checker.getSymbolAtLocation(value),
        value,
        strict,
      );
    }
    return binding.strict
      ? this.flowValue(binding.argument, true)
      : this.serializeNode(binding.argument);
  }

  /** The argument that `expression`, a parameter of a followed generic function, is bound to. */
  private binding(
    expression: Expression,
  ): { argument: Expression; strict: boolean } | undefined {
    const value = skipOuterExpressions(
      expression,
      OuterExpressionKinds.Parentheses,
    );
    const symbol = isIdentifier(value)
      ? this.checker.getSymbolAtLocation(value)
      : undefined;
    return symbol && this.#arguments.get(symbol.id);
  }

  /**
   * The {@link flowValue flow} of the const that `symbol` names, read at
   * `location`: undefined for a binding with a declared type, or one the code
   * narrowed at `location`, whose type stands.
   */
  private flowOfBinding(
    symbol: TsSymbol | undefined,
    location: Node,
    strict: boolean,
  ): DerivedValue | undefined {
    const declaration = declarationOf(symbol);
    if (
      !declaration ||
      !isVariableDeclaration(declaration) ||
      !isVariableDeclarationList(declaration.parent) ||
      !(declaration.parent.flags & NodeFlags.Const) ||
      declaration.type ||
      !declaration.initializer ||
      this.checker.getTypeAtLocation(location) !==
        this.checker.getTypeAtLocation(declaration.name)
    ) {
      return undefined;
    }
    return this.flowValue(declaration.initializer, strict);
  }

  /**
   * What a call to a function of the program returns: each value its body
   * returns, serialized on its own. TypeScript merges returned object
   * literals that widen to one type, so the call's type can hold one
   * return's literals for all of them. A generic function (its return type
   * names a type variable, its own or its class's) is followed only through
   * flows, with each parameter bound to the call's argument, since anything
   * else in its body is typed by unbound type parameters. A function with a
   * declared return type that names no type variable, an async or generator
   * body, a return of nothing or a recursive call is read by its type.
   */
  private serializeReturnedValues(
    call: CallExpression,
    strict: boolean,
  ): DerivedValue | undefined {
    const callee = isPropertyAccessExpression(call.expression)
      ? call.expression.name
      : call.expression;
    let declaration = declarationOf(referencedSymbol(callee, this.checker));
    if (
      declaration &&
      isVariableDeclaration(declaration) &&
      isVariableDeclarationList(declaration.parent) &&
      declaration.parent.flags & NodeFlags.Const &&
      declaration.initializer
    ) {
      declaration = skipOuterExpressions(
        declaration.initializer,
        OuterExpressionKinds.Parentheses,
      );
    }
    if (
      !declaration ||
      !isFunctionLikeDeclaration(declaration) ||
      !declaration.body ||
      declaration.asteriskToken ||
      declaration.modifiers?.some(
        (modifier) => modifier.kind === SyntaxKind.AsyncKeyword,
      ) ||
      this.#following.has(declaration)
    ) {
      return undefined;
    }
    const generic = this.mentionsTypeVariable(
      this.checker.getReturnTypeOfSignature(
        this.checker.getSignatureFromDeclaration(declaration),
      ),
    );
    if (declaration.type && !generic) {
      return undefined;
    }
    const called = this.checker.getTypeAtLocation(call);
    const members = called.isUnionType() ? called.getTypes() : [called];
    if (
      members.some(
        (member) => member.flags & (TypeFlags.Undefined | TypeFlags.Void),
      )
    ) {
      return undefined;
    }
    const returned = returnedExpressions(declaration.body);
    if (!returned) {
      return undefined;
    }
    const bound: number[] = [];
    if (generic) {
      for (const [index, parameter] of declaration.parameters.entries()) {
        const argument = call.arguments[index];
        const symbol = isIdentifier(parameter.name)
          ? this.checker.getSymbolAtLocation(parameter.name)
          : undefined;
        if (symbol && argument && !parameter.dotDotDotToken) {
          this.#arguments.set(symbol.id, { argument, strict });
          bound.push(symbol.id);
        }
      }
    }
    this.#following.add(declaration);
    try {
      const values = returned.map((expression) =>
        generic
          ? this.flowValue(expression, true)
          : this.serializeNode(expression),
      );
      if (!values.every((value) => value !== undefined)) {
        return undefined;
      }
      return values.length === 1 ? values[0] : serializeUnion(values, false);
    } finally {
      this.#following.delete(declaration);
      for (const id of bound) {
        this.#arguments.delete(id);
      }
    }
  }

  /**
   * What a call returns when its signature returns its own type parameter,
   * or an array of it, that only a callback's return infers, as Array's map
   * does: each value the callback returns, serialized on its own. A type
   * parameter that another parameter names can be inferred from more than
   * one candidate, and an object literal that spreads a value cannot split a
   * spread union as the checker does, so for either the call's type stands.
   */
  private serializeCallbackReturns(
    call: CallExpression,
    strict: boolean,
  ): DerivedValue | undefined {
    const target = this.checker.getResolvedSignature(call).getTarget();
    if (!target) {
      return undefined;
    }
    const returned = this.checker.getReturnTypeOfSignature(target);
    const element =
      returned.isTypeReference() && this.checker.isArrayLikeType(returned)
        ? this.checker.getTypeArguments(returned)[0]
        : returned;
    if (
      !element ||
      !target.getTypeParameters().some(({ id }) => id === element.id)
    ) {
      return undefined;
    }
    const holders = target
      .getParameters()
      .map((parameter, index) => ({
        index,
        type: this.checker.getTypeOfSymbol(parameter),
      }))
      .filter(({ type }) => this.namesType(type, element));
    const [holder] = holders;
    if (!holder || holders.length !== 1) {
      return undefined;
    }
    const [signature, ...others] = holder.type.getCallSignatures();
    const argument = call.arguments[holder.index];
    const body =
      argument &&
      skipOuterExpressions(argument, OuterExpressionKinds.Parentheses);
    if (
      !signature ||
      others.length > 0 ||
      this.checker.getReturnTypeOfSignature(signature).id !== element.id ||
      signature
        .getParameters()
        .some((parameter) =>
          this.namesType(this.checker.getTypeOfSymbol(parameter), element),
        ) ||
      !body ||
      !(isArrowFunction(body) || isFunctionExpression(body)) ||
      body.asteriskToken ||
      body.modifiers?.some(
        (modifier) => modifier.kind === SyntaxKind.AsyncKeyword,
      )
    ) {
      return undefined;
    }
    const expressions = returnedExpressions(body.body);
    if (
      !expressions ||
      expressions.some((expression) => {
        const value = skipOuterExpressions(
          expression,
          OuterExpressionKinds.Parentheses,
        );
        return (
          isObjectLiteralExpression(value) &&
          value.properties.some(
            (property) => property.kind === SyntaxKind.SpreadAssignment,
          )
        );
      })
    ) {
      return undefined;
    }
    const values = expressions.map((expression) =>
      strict
        ? this.flowValue(expression, true)
        : this.serializeNode(expression),
    );
    if (!values.every((value) => value !== undefined)) {
      return undefined;
    }
    const [only] = values;
    const value =
      only !== undefined && values.length === 1
        ? only
        : serializeUnion(values, false);
    return element.id === returned.id
      ? value
      : {
          [deriveSymbol]: true,
          kind: 'array',
          optional: false,
          [$types]: [value],
        };
  }

  /**
   * Whether TypeScript can merge the object literal `literal` with a sibling
   * into one type: as an element of an array literal, a branch of a
   * conditional, an operand of ??, || or &&, one of several values its
   * function returns, or an argument whose type parameter another argument
   * also feeds. Its initializers then hold one sibling's values, not the
   * type's.
   */
  private mergesWithSiblings(literal: Node): boolean {
    let node = literal;
    let parent = node.parent;
    while (
      isParenthesizedExpression(parent) ||
      isSatisfiesExpression(parent) ||
      (isPropertyAssignment(parent) && parent.initializer === node) ||
      (isObjectLiteralExpression(parent) && isPropertyAssignment(node)) ||
      ((isAsExpression(parent) || isTypeAssertion(parent)) &&
        !isConstTypeReference(parent.type))
    ) {
      node = parent;
      parent = node.parent;
    }
    if (isArrayLiteralExpression(parent)) {
      return true;
    }
    if (isConditionalExpression(parent)) {
      return parent.whenTrue === node || parent.whenFalse === node;
    }
    if (isBinaryExpression(parent)) {
      return [
        SyntaxKind.QuestionQuestionToken,
        SyntaxKind.BarBarToken,
        SyntaxKind.AmpersandAmpersandToken,
      ].includes(parent.operatorToken.kind);
    }
    if (
      (isCallExpression(parent) || isNewExpression(parent)) &&
      isExpression(node) &&
      parent.arguments?.includes(node)
    ) {
      return this.sharesTypeParameter(parent, parent.arguments.indexOf(node));
    }
    if (!isReturnStatement(parent)) {
      return false;
    }
    const scope = findAncestor(parent, isFunctionLikeDeclaration);
    return (
      scope?.body !== undefined &&
      (returnedExpressions(scope.body)?.length ?? 0) > 1
    );
  }

  /**
   * Whether the argument at `index` feeds a type parameter of the call's own
   * signature that another argument also feeds, so TypeScript infers it from
   * both and keeps one candidate's type.
   */
  private sharesTypeParameter(
    call: CallExpression | NewExpression,
    index: number,
  ): boolean {
    const target = this.checker.getResolvedSignature(call).getTarget();
    if (!target) {
      return false;
    }
    const parameters = target.getParameters();
    const typeAt = (position: number) => {
      const parameter =
        target.hasRestParameter && position >= parameters.length - 1
          ? parameters.at(-1)
          : parameters[position];
      return parameter && this.checker.getTypeOfSymbol(parameter);
    };
    const own = typeAt(index);
    const others = (call.arguments ?? [])
      .map((_, position) => position)
      .filter((position) => position !== index)
      .map(typeAt);
    return (
      own !== undefined &&
      target
        .getTypeParameters()
        .some(
          (variable) =>
            this.namesType(own, variable) &&
            others.some(
              (type) => type !== undefined && this.namesType(type, variable),
            ),
        )
    );
  }

  private warn(message: string, node?: Node) {
    const parts = [`\x1b[33m\u26a0 ${message}\x1b[0m`];
    const location = node ? nodeLocation(node) : undefined;
    if (location !== undefined) {
      parts.push(`  at \x1b[36m${location}\x1b[0m`);
    } else if (this.trace.file !== undefined) {
      parts.push(`  at \x1b[36m${this.trace.file}\x1b[0m`);
    }
    if (this.trace.operation !== undefined) {
      parts.push(`  in \x1b[2m${this.trace.operation}\x1b[0m`);
    }
    console.warn(parts.join('\n'));
  }

  /**
   * The component name of an interface. A generic interface's instantiation has
   * its own members, so each one is its own component: one whose type arguments
   * are all its type parameters' defaults keeps the interface's name, as
   * UIMessage does, and any other is named after its type arguments, so
   * Box<'x'> is Box_x. A name past maxComponentNameLength is cut at a word and
   * ends with a hash of the instantiation's full spelling, so it stays a
   * usable file name and two instantiations that share the cut text keep
   * their own names whichever a route meets first. An instantiation name that
   * another instantiation holds takes the first free numeric suffix; one that a
   * declaration holds fails, as {@link claim} says.
   */
  private componentNameOf(type: Type, symbol: TsSymbol): string {
    if (!type.isTypeReference()) {
      return this.claim(symbol.name, { kind: 'declaration', symbol });
    }
    return this.nameInstantiation(
      type,
      symbol,
      this.checker.getTypeArguments(type),
      type.getTarget().getTypeParameters(),
    );
  }

  /**
   * The component name of a recursive type alias. Each instantiation of a
   * generic alias has its own members, so it is named after its type
   * arguments as {@link componentNameOf} names a generic interface's: Tree<'x'>
   * is Tree_x, and two uses of Tree<'x'> are one component. The alias's own
   * declared type, instantiated with its type parameters, keeps its name.
   */
  private nameAliasInstantiation(type: Type, alias: TsSymbol): string {
    const declared = this.checker.getDeclaredTypeOfSymbol(alias);
    if (declared.id === type.id) {
      return this.claim(alias.name, { kind: 'declaration', symbol: alias });
    }
    const typeParameters = declared
      .getAliasTypeArguments()
      .filter((parameter) => parameter.isTypeParameter());
    return this.nameInstantiation(
      type,
      alias,
      type.getAliasTypeArguments(),
      typeParameters,
    );
  }

  private nameInstantiation(
    type: Type,
    symbol: TsSymbol,
    typeArguments: readonly Type[],
    typeParameters: readonly TypeParameter[],
  ): string {
    const declaration: ComponentOwner = { kind: 'declaration', symbol };
    if (typeArguments.length === 0) {
      return this.claim(symbol.name, declaration);
    }
    const known = this.instantiationNames.get(type.id);
    if (known !== undefined) {
      return known;
    }
    const defaulted = typeArguments.every(
      (argument, index) =>
        typeParameters[index]?.getDefault()?.id === argument.id,
    );
    if (defaulted) {
      return this.claim(symbol.name, declaration);
    }
    const spelling = [
      symbol.name,
      ...typeArguments.map((argument) =>
        this.checker.typeToString(
          argument,
          undefined,
          TypeFormatFlags.NoTruncation,
        ),
      ),
    ].join('_');
    let base = spelling.replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '');
    if (base.length > maxComponentNameLength) {
      const digest = hash('sha256', spelling).slice(0, 8);
      const room = maxComponentNameLength - digest.length - 1;
      const cut = base.lastIndexOf('_', room);
      base = `${base.slice(0, cut > 0 ? cut : room)}_${digest}`;
    }
    const instantiation: ComponentOwner = {
      kind: 'instantiation',
      type,
      target: symbol,
    };
    let component = base;
    for (
      let suffix = 2;
      this.#owners.get(component)?.kind === 'instantiation';
      suffix++
    ) {
      component = `${base}_${suffix}`;
    }
    this.claim(component, instantiation);
    this.instantiationNames.set(type.id, component);
    return component;
  }

  /**
   * Gives `name` to `owner`, the declaration or instantiation it stands for.
   * The same declaration takes its name again; a name that something else
   * holds fails, naming both declarations, since two schemas under one name
   * would type one route's response as the other's (#4941).
   */
  private claim(name: string, owner: ComponentOwner): string {
    const holder = this.#owners.get(name);
    if (!holder) {
      this.#owners.set(name, owner);
      return name;
    }
    if (
      holder.kind === 'declaration' &&
      owner.kind === 'declaration' &&
      holder.symbol === owner.symbol
    ) {
      return name;
    }
    throw new Error(
      `${this.#operationPrefix()}two different declarations share the component name "${name}": ${this.describe(holder)} and ${this.describe(owner)}; rename one of them.`,
    );
  }

  private describe(owner: ComponentOwner): string {
    const symbol = owner.kind === 'declaration' ? owner.symbol : owner.target;
    const declaration = declarationOf(symbol);
    const location = declaration ? nodeLocation(declaration) : undefined;
    const name =
      owner.kind === 'declaration'
        ? symbol.name
        : this.checker.typeToString(
            owner.type,
            undefined,
            TypeFormatFlags.NoTruncation,
          );
    return location === undefined ? name : `${name} at ${location}`;
  }

  serializeType(type: Type): DerivedType {
    return this.serialize(type, 'none');
  }

  private serialize(type: Type, widening: LiteralWidening): DerivedType {
    const aliasSymbol = type.getAliasSymbol();
    if (!aliasSymbol) {
      return this.serializeResolved(type, widening);
    }
    if (this.activeAliases.has(type)) {
      this.activeAliases.set(type, true);
      return {
        [deriveSymbol]: true,
        optional: false,
        [$types]: [
          `#/components/schemas/${this.nameAliasInstantiation(type, aliasSymbol)}`,
        ],
      };
    }

    this.activeAliases.set(type, false);
    try {
      const result = this.serializeResolved(type, widening);
      if (this.activeAliases.get(type)) {
        this.collector[this.nameAliasInstantiation(type, aliasSymbol)] = result;
      }
      return result;
    } finally {
      this.activeAliases.delete(type);
    }
  }

  private serializeResolved(
    type: Type,
    widening: LiteralWidening,
  ): DerivedType {
    const symbol = type.getSymbol();
    const typeName = type.getAliasSymbol()?.name ?? symbol?.name;
    const mappedType =
      typeName === undefined ? undefined : this.#types[typeName];
    if (mappedType) {
      return this.#mapped(mappedType);
    }
    if (symbol?.name === 'Date') {
      return {
        [deriveSymbol]: true,
        kind: 'date',
        optional: false,
        [$types]: ['string'],
      };
    }
    const indexType = type.getStringIndexType();
    if (indexType) {
      return {
        [deriveSymbol]: true,
        kind: 'record',
        optional: false,
        [$types]: [this.serialize(indexType, widening)],
      };
    }
    if (type.isErrorType()) {
      throw new UnresolvedTypeError(this.trace.operation, undefined);
    }
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) {
      return {
        [deriveSymbol]: true,
        optional: false,
        [$types]: [],
      };
    }
    if (type.flags & (TypeFlags.Never | TypeFlags.Undefined)) {
      return {
        [deriveSymbol]: true,
        kind: 'never',
        optional: (type.flags & TypeFlags.Undefined) !== 0,
        [$types]: [],
      };
    }
    if (
      type.isStringLiteralType() ||
      type.isNumberLiteralType() ||
      type.isBooleanLiteralType()
    ) {
      const literal = serializeLiteral(type.value);
      return widening === 'all'
        ? {
            [deriveSymbol]: true,
            optional: false,
            [$types]: literal[$types],
          }
        : literal;
    }
    if (type.flags & (TypeFlags.TemplateLiteral | TypeFlags.String)) {
      return {
        [deriveSymbol]: true,
        optional: false,
        [$types]: ['string'],
      };
    }
    if (type.flags & TypeFlags.Number) {
      return {
        [deriveSymbol]: true,
        optional: false,
        [$types]: ['number'],
      };
    }
    if (type.flags & TypeFlags.Boolean) {
      return {
        [deriveSymbol]: true,
        optional: false,
        [$types]: ['boolean'],
      };
    }
    if (type.flags & TypeFlags.Null) {
      return {
        [deriveSymbol]: true,
        optional: false,
        [$types]: ['null'],
      };
    }
    if (type.isIntersectionType() && !this.intersectsObjects(type)) {
      let optional: boolean | undefined;
      const types: DerivedType[] = [];
      for (const intersectionType of type.getTypes()) {
        if (optional === undefined) {
          optional = (intersectionType.flags & TypeFlags.Undefined) !== 0;
          if (optional) {
            continue;
          }
        }

        types.push(this.serialize(intersectionType, widening));
      }
      return {
        [deriveSymbol]: true,
        kind: 'intersection',
        optional: optional === true,
        [$types]: types,
      };
    }
    if (type.isUnionType()) {
      let optional: boolean | undefined;
      const types: DerivedType[] = [];
      for (const unionType of type.getTypes()) {
        if (optional === undefined) {
          // ignore undefined
          optional = (unionType.flags & TypeFlags.Undefined) !== 0;
          if (optional) {
            continue;
          }
        }

        types.push(this.serialize(unionType, widening));
      }
      return serializeUnion(types, optional === true);
    }
    if (this.checker.isArrayLikeType(type)) {
      const elementType = this.checker.getIndexTypeOfType(
        type,
        IndexKind.Number,
      );
      if (!elementType) {
        const typeName = symbol?.name ?? '<unknown>';
        this.warn(
          `Could not find element type for array type ${typeName}`,
          declarationOf(symbol),
        );
        return {
          [deriveSymbol]: true,
          optional: false,
          kind: 'array',
          [$types]: ['any'],
        };
      }
      const itemWidening: LiteralWidening =
        widening === 'all' ? 'all' : 'values';
      return {
        kind: 'array',
        optional: false,
        [deriveSymbol]: true,
        [$types]: [this.serialize(elementType, itemWidening)],
      };
    }
    if (this.hasNoJsonForm(type)) {
      return {
        [deriveSymbol]: true,
        kind: 'never',
        optional: true,
        [$types]: [],
      };
    }
    if (type.isObjectType() && type.objectFlags & ObjectFlags.Class) {
      const declaration = symbol?.valueDeclaration?.resolve();
      if (!declaration) {
        return {
          [deriveSymbol]: true,
          optional: false,
          [$types]: symbol ? [symbol.name] : [],
        };
      }
      return this.#locating(declaration, () =>
        isClassDeclaration(declaration)
          ? this.#serializeClass(declaration)
          : this.serializeType(this.checker.getTypeAtLocation(declaration)),
      );
    }
    if (symbol && symbol.flags & SymbolFlags.Interface) {
      const name = this.componentNameOf(type, symbol);
      if (this.collector[name] === undefined) {
        this.collector[name] = {};
        const properties: DerivedProps = {};
        for (const property of this.checker.getPropertiesOfType(type)) {
          if (this.writesMember(property)) {
            properties[property.name] = this.#documented(
              property,
              this.serializeType(this.checker.getTypeOfSymbol(property)),
            );
          }
        }
        this.collector[name] = sortObjectKeys(properties);
      }
      return {
        [deriveSymbol]: true,
        optional: false,
        [$types]: [`#/components/schemas/${name}`],
      };
    }
    if (type.flags & TypeFlags.Object || this.intersectsObjects(type)) {
      const mappedObject = symbol ? this.#types[symbol.name] : undefined;
      if (mappedObject) {
        return this.#mapped(mappedObject);
      }
      const properties = this.checker
        .getPropertiesOfType(type)
        .filter((prop) => this.writesMember(prop));
      if (properties.length > 0) {
        const serializedProps: DerivedProps = {};
        for (const prop of properties) {
          // A mapped type's property, such as z.infer's, carries its source
          // property's declarations, whose initializers hold the source's
          // values (a z.object() shape's ZodOptional), so only its type
          // describes it.
          const declarations =
            prop.checkFlags & CheckFlags.Mapped ? [] : prop.declarations;
          // A sibling object literal TypeScript merged into this type holds
          // other values, so a literal that does not stand alone gives only
          // its syntax (as const) and the property's own type stands.
          const propAssingment = declarations
            .find(isPropertyAssignment.Handle)
            ?.resolve();
          const shorthand = declarations
            .find(isShorthandPropertyAssignment.Handle)
            ?.resolve();
          const declaring = propAssingment ?? shorthand;
          // A value's own type keeps its literals. One written in a generic
          // body names type parameters, so the property's instantiated type
          // stands in for it.
          let valueType: Type | undefined;
          if (declaring && this.mergesWithSiblings(declaring.parent)) {
            valueType = this.checker.getTypeOfSymbol(prop);
          } else if (propAssingment) {
            valueType = this.typeOfExpression(propAssingment.initializer);
          } else if (shorthand) {
            valueType = this.typeOfShorthand(shorthand);
          }
          if (valueType && !this.mentionsTypeVariable(valueType)) {
            let valueWidening = widening;
            if (
              propAssingment
                ? this.listsConstExpression(propAssingment.initializer)
                : this.bindsConstList(
                    shorthand &&
                      this.checker.getShorthandAssignmentValueSymbol(shorthand),
                  )
            ) {
              valueWidening = 'all';
            } else if (
              propAssingment &&
              this.isConstAsserted(propAssingment.initializer)
            ) {
              valueWidening = 'none';
            }
            const value = this.serializeValue(valueType, valueWidening);
            // Only the symbol knows that a property comes from a conditional
            // spread (...(cond && { p })); its value's type never holds undefined.
            serializedProps[prop.name] = this.#documented(
              prop,
              prop.flags & SymbolFlags.Optional
                ? { ...value, optional: true }
                : value,
            );
          } else {
            const propType = this.checker.getTypeOfSymbol(prop);
            serializedProps[prop.name] = this.#documented(
              prop,
              this.serializeType(propType),
            );
          }
        }
        return {
          [deriveSymbol]: true,
          kind: 'object',
          optional: false,
          [$types]: [sortObjectKeys(serializedProps)],
        };
      }
      // A mapped type whose keys come from a type parameter (zod's
      // { [P in keyof T]?: Issue[] } inside a generic function) has no
      // properties of its own: it is a record of its template type.
      if (type.isMappedType()) {
        return {
          [deriveSymbol]: true,
          kind: 'record',
          optional: false,
          [$types]: [this.serialize(type.getTemplateType(), widening)],
        };
      }
      return {
        [deriveSymbol]: true,
        kind: 'object',
        optional: false,
        [$types]: [{}],
      };
    }

    this.warn(
      `Unhandled type: ${type.flags} ${TypeFlags[type.flags]}`,
      declarationOf(symbol),
    );

    return {
      [deriveSymbol]: true,
      optional: false,
      [$types]: [
        this.checker.typeToString(
          type,
          undefined,
          TypeFormatFlags.NoTruncation,
        ),
      ],
    };
  }

  private serializeValue(type: Type, widening: LiteralWidening): DerivedType {
    return this.serialize(
      type,
      widening === 'values' && type.isLiteralType() ? 'all' : widening,
    );
  }

  /**
   * Preserve the inferred type of `satisfies` expressions unless the operand is
   * an empty array; only then recover its declared element type.
   */
  private typeOfExpression(node: Expression, seen = new Set<TsSymbol>()): Type {
    const satisfies = this.emptyArraySatisfies(node);
    if (satisfies) {
      return this.checker.getTypeFromTypeNode(satisfies.type);
    }
    const expression = skipOuterExpressions(
      node,
      OuterExpressionKinds.Parentheses,
    );

    if (isIdentifier(expression)) {
      const symbol = this.checker.getSymbolAtLocation(expression);
      const declaration = (
        symbol?.valueDeclaration ?? symbol?.declarations[0]
      )?.resolve();
      if (
        symbol &&
        !seen.has(symbol) &&
        declaration &&
        isVariableDeclaration(declaration) &&
        isVariableDeclarationList(declaration.parent) &&
        declaration.parent.flags & NodeFlags.Const
      ) {
        seen.add(symbol);
        const narrowed = this.checker.getTypeAtLocation(expression);
        if (narrowed !== this.checker.getTypeAtLocation(declaration.name)) {
          return narrowed;
        }
        if (declaration.type) {
          return this.checker.getTypeFromTypeNode(declaration.type);
        }
        if (declaration.initializer) {
          return this.typeOfExpression(declaration.initializer, seen);
        }
      }
    }

    if (
      isArrayLiteralExpression(expression) &&
      expression.elements.length === 1
    ) {
      const [element] = expression.elements;
      if (element && isSpreadElement(element)) {
        return this.typeOfExpression(element.expression, seen);
      }
    }

    return this.checker.getTypeAtLocation(expression);
  }

  private isConstAsserted(node: Expression): boolean {
    const expression = skipOuterExpressions(
      node,
      OuterExpressionKinds.Parentheses,
    );
    return (
      (isAsExpression(expression) || isTypeAssertion(expression)) &&
      isConstTypeReference(expression.type)
    );
  }

  private emptyArraySatisfies(
    node: Expression,
  ): SatisfiesExpression | undefined {
    const expression = skipOuterExpressions(
      node,
      OuterExpressionKinds.Parentheses,
    );
    if (!isSatisfiesExpression(expression)) {
      return undefined;
    }
    const operand = skipOuterExpressions(
      expression.expression,
      OuterExpressionKinds.Parentheses,
    );
    if (!isArrayLiteralExpression(operand) || operand.elements.length > 0) {
      return undefined;
    }
    const annotation = this.checker.getTypeFromTypeNode(expression.type);
    return this.checker.isArrayLikeType(annotation) ? expression : undefined;
  }

  private typeOfShorthand(node: ShorthandPropertyAssignment): Type | undefined {
    const declaration = declarationOf(
      aliasTarget(
        this.checker.getShorthandAssignmentValueSymbol(node),
        this.checker,
      ),
    );
    if (
      !declaration ||
      !isVariableDeclaration(declaration) ||
      !declaration.initializer
    ) {
      return undefined;
    }
    return this.emptyArraySatisfies(declaration.initializer)
      ? this.typeOfExpression(declaration.initializer)
      : this.checker.getTypeAtLocation(node.name);
  }

  /**
   * The schema of what `node` sends. With a binding, `node` is in an error
   * handler and a read of a member off its error parameter stands for what the
   * bound throw site gives that member; only the parts that read the error
   * parameter are read by node, so everything else serializes as without one.
   */
  serializeNode(node: Node, binding?: ThrownBinding): DerivedValue {
    return this.#locating(node, () =>
      binding?.readsError(node)
        ? this.serializeBound(node, binding)
        : this.serializeNodeType(node),
    );
  }

  /** What `read` gives, where a type that does not resolve is reported at `node`. */
  #locating<T>(node: Node, read: () => T): T {
    try {
      return read();
    } catch (error) {
      // The innermost node whose type does not resolve names the place.
      if (
        error instanceof UnresolvedTypeError &&
        error.location === undefined
      ) {
        throw new UnresolvedTypeError(
          error.operation,
          nodeLocation(node) ?? this.trace.file,
        );
      }
      throw error;
    }
  }

  private serializeBound(node: Node, binding: ThrownBinding): DerivedValue {
    const local = binding.localConst(node);
    if (local) {
      return this.serializeNode(local.initializer, local.binding);
    }
    if (binding.isError(node)) {
      return this.serializeType(binding.site.type);
    }
    const name = binding.memberRead(node);
    if (name !== undefined) {
      const member = binding.member(name);
      if (!member) {
        return this.serializeNodeType(node);
      }
      switch (member.kind) {
        case 'type':
          return this.serializeType(member.type);
        case 'literal':
          return serializeLiteral(member.value);
        case 'expression':
          return this.serializeNode(member.expression);
      }
    }
    if (isParenthesizedExpression(node)) {
      return this.serializeNode(node.expression, binding);
    }
    if (isConditionalExpression(node)) {
      const taken = binding.decide(node.condition);
      if (taken !== undefined) {
        return this.serializeNode(
          taken ? node.whenTrue : node.whenFalse,
          binding,
        );
      }
    }
    if (isObjectLiteralExpression(node)) {
      return this.serializeObjectLiteral(node, binding);
    }
    return this.serializeNodeType(node);
  }

  /**
   * What a property's value serializes from: its type, or, for an object
   * literal that reads the bound error, its serialized form.
   */
  private propertyValue(
    initializer: Expression,
    binding: ThrownBinding | undefined,
  ): { type: Type } | { serialized: DerivedValue } {
    if (!binding?.readsError(initializer)) {
      const value = skipOuterExpressions(
        initializer,
        OuterExpressionKinds.Parentheses,
      );
      if (this.listsConstExpression(value)) {
        return {
          serialized: this.serialize(this.typeOfExpression(value), 'all'),
        };
      }
      const flowed = this.flowValue(value, false);
      return flowed === undefined
        ? { type: this.typeOfExpression(initializer) }
        : { serialized: flowed };
    }
    const expression = skipOuterExpressions(
      initializer,
      OuterExpressionKinds.Parentheses,
    );
    const local = binding.localConst(expression);
    if (local) {
      return this.propertyValue(local.initializer, local.binding);
    }
    if (binding.isError(expression)) {
      return { type: binding.site.type };
    }
    const name = binding.memberRead(expression);
    if (name !== undefined) {
      const member = binding.member(name);
      if (!member) {
        return { type: this.typeOfExpression(expression) };
      }
      switch (member.kind) {
        case 'type':
          return { type: member.type };
        case 'literal':
          return { serialized: serializeLiteral(member.value) };
        case 'expression':
          return { type: this.typeOfExpression(member.expression) };
      }
    }
    if (isConditionalExpression(expression)) {
      const taken = binding.decide(expression.condition);
      if (taken !== undefined) {
        return this.propertyValue(
          taken ? expression.whenTrue : expression.whenFalse,
          binding,
        );
      }
    }
    if (isObjectLiteralExpression(expression)) {
      return {
        serialized: {
          [deriveSymbol]: true,
          kind: 'object',
          optional: false,
          [$types]: [this.serializeObjectLiteral(expression, binding)],
        },
      };
    }
    return { type: this.typeOfExpression(initializer) };
  }

  /**
   * The properties a spread that reads the bound error adds, and the names a
   * spread the site does not take leaves out: `...(cond && { … })`.
   */
  private boundSpread(
    expression: Expression,
    binding: ThrownBinding,
  ): { props: DerivedProps; dropped: string[] } | undefined {
    const spread = skipOuterExpressions(
      expression,
      OuterExpressionKinds.Parentheses,
    );
    const local = binding.localConst(spread);
    if (local) {
      return this.boundSpread(local.initializer, local.binding);
    }
    if (isObjectLiteralExpression(spread)) {
      return {
        props: this.serializeObjectLiteral(spread, binding),
        dropped: [],
      };
    }
    if (isConditionalExpression(spread)) {
      const taken = binding.decide(spread.condition);
      return taken === undefined
        ? undefined
        : this.boundSpread(taken ? spread.whenTrue : spread.whenFalse, binding);
    }
    if (
      isBinaryExpression(spread) &&
      spread.operatorToken.kind === SyntaxKind.AmpersandAmpersandToken
    ) {
      const taken = binding.decide(spread.left);
      if (taken === true) {
        return this.boundSpread(spread.right, binding);
      }
      if (taken === false) {
        return {
          props: {},
          dropped: this.checker
            .getPropertiesOfType(this.checker.getTypeAtLocation(spread.right))
            .map(({ name }) => name),
        };
      }
    }
    return undefined;
  }

  private serializeObjectLiteral(
    node: ObjectLiteralExpression,
    binding?: ThrownBinding,
  ): DerivedProps {
    const symbolType = this.checker.getTypeAtLocation(node);
    const props: DerivedProps = {};

    const dropped = new Set<string>();
    const assign = (
      name: string,
      value: { type: Type } | { serialized: DerivedValue },
    ) => {
      if ('serialized' in value) {
        props[name] = value.serialized;
      } else if (this.hasNoJsonForm(value.type)) {
        dropped.add(name);
      } else {
        props[name] = this.serializeType(value.type);
      }
    };
    for (const prop of node.properties) {
      if (isPropertyAssignment(prop)) {
        const key = propertyKey(prop.name, this.checker);
        if (key !== undefined) {
          assign(key, this.propertyValue(prop.initializer, binding));
        }
      } else if (isShorthandPropertyAssignment(prop)) {
        const local = binding?.localConst(prop);
        if (local) {
          assign(
            prop.name.getText(),
            this.propertyValue(local.initializer, local.binding),
          );
        } else {
          const flowed = this.flowOfBinding(
            this.checker.getShorthandAssignmentValueSymbol(prop),
            prop.name,
            false,
          );
          const type = this.typeOfShorthand(prop);
          if (flowed !== undefined) {
            assign(prop.name.getText(), { serialized: flowed });
          } else if (type) {
            assign(
              prop.name.getText(),
              this.bindsConstList(
                this.checker.getShorthandAssignmentValueSymbol(prop),
              )
                ? { serialized: this.serialize(type, 'all') }
                : { type },
            );
          }
        }
      } else if (prop.kind === SyntaxKind.SpreadAssignment) {
        const bound = binding?.readsError(prop.expression)
          ? this.boundSpread(prop.expression, binding)
          : undefined;
        if (bound) {
          for (const name of bound.dropped) {
            if (!Object.hasOwn(props, name)) {
              dropped.add(name);
            }
          }
          for (const [name, value] of Object.entries(bound.props)) {
            dropped.delete(name);
            props[name] = value;
          }
          continue;
        }
        // A spread reads its source as a variable does, so a const object's
        // literals survive the copy; a later property still overrides them.
        const source = this.serializeType(
          this.typeOfExpression(prop.expression),
        );
        if (source.kind === 'object') {
          for (const [name, value] of Object.entries(source[$types][0])) {
            dropped.delete(name);
            props[name] = value;
          }
        }
      }
    }

    for (const symbol of symbolType.getProperties()) {
      if (
        !this.keyedBySymbol(symbol) &&
        !Object.hasOwn(props, symbol.name) &&
        !dropped.has(symbol.name)
      ) {
        const type = this.checker.getTypeOfSymbol(symbol);
        if (!this.hasNoJsonForm(type)) {
          props[symbol.name] = this.serializeType(type);
        }
      }
    }

    return sortObjectKeys(props);
  }

  private serializeNodeType(node: Node): DerivedValue {
    if (isExpression(node) && this.listsConstExpression(node)) {
      return this.serialize(this.typeOfExpression(node), 'all');
    }
    const flowed = isExpression(node) ? this.flowValue(node, false) : undefined;
    if (flowed !== undefined) {
      return flowed;
    }
    if (isObjectLiteralExpression(node)) {
      return this.serializeObjectLiteral(node);
    }
    // A read takes the type its position narrows it to, as a typeof check
    // does; a declaration has no position to narrow.
    if (isPropertyAccessExpression(node)) {
      return this.serializeType(this.checker.getTypeAtLocation(node));
    }
    if (isPropertyDeclaration(node)) {
      const symbol = this.checker.getSymbolAtLocation(node.name);
      if (!symbol) {
        this.warn(`No symbol found for ${node.name.getText()}`, node);
        return null;
      }
      const type = this.checker.getTypeOfSymbol(symbol);
      return this.serializeType(type);
    }
    if (isClassDeclaration(node)) {
      return this.#serializeClass(node);
    }
    if (isIdentifier(node)) {
      const symbol = this.checker.getSymbolAtLocation(node);
      if (!symbol) {
        this.warn(`No symbol found for identifier ${node.getText()}`, node);
        return null;
      }
      return this.serializeType(this.typeOfExpression(node));
    }
    if (isCallExpression(node)) {
      return this.serializeType(this.checker.getTypeAtLocation(node));
    }
    if (
      isAwaitExpression(node) ||
      isNewExpression(node) ||
      isAsExpression(node)
    ) {
      return this.serializeType(this.checker.getTypeAtLocation(node));
    }
    if (isSatisfiesExpression(node)) {
      return this.serializeType(this.typeOfExpression(node));
    }
    if (node.kind === SyntaxKind.NullKeyword) {
      return {
        [deriveSymbol]: true,
        optional: false,
        [$types]: ['null'],
      };
    }
    if (node.kind === SyntaxKind.TrueKeyword) {
      return {
        [deriveSymbol]: true,
        optional: false,
        kind: 'literal',
        value: true,
        [$types]: ['boolean'],
      };
    }
    if (node.kind === SyntaxKind.FalseKeyword) {
      return {
        [deriveSymbol]: true,
        optional: false,
        kind: 'literal',
        value: false,
        [$types]: ['boolean'],
      };
    }
    if (isArrayLiteralExpression(node)) {
      const type = this.typeOfExpression(node);
      return this.serializeType(type);
    }
    if (
      isStringLiteral(node) ||
      isNumericLiteral(node) ||
      isTemplateExpression(node) ||
      isNoSubstitutionTemplateLiteral(node) ||
      isTaggedTemplateExpression(node) ||
      isBinaryExpression(node)
    ) {
      return this.serializeType(this.checker.getTypeAtLocation(node));
    }
    if (isParenthesizedExpression(node)) {
      return this.serializeType(this.typeOfExpression(node));
    }
    if (isNonNullExpression(node)) {
      return this.serializeType(this.checker.getTypeAtLocation(node));
    }
    if (isExpression(node)) {
      return this.serializeType(this.typeOfExpression(node));
    }

    this.warn(
      `Unhandled node: ${SyntaxKind[node.kind]} "${node.getText()}" (type: ${this.checker.typeToString(
        this.checker.getTypeAtLocation(node),
        undefined,
        TypeFormatFlags.NoTruncation,
      )})`,
      node,
    );

    return {
      [deriveSymbol]: true,
      optional: false,
      [$types]: ['any'],
    };
  }

  /**
   * An instance is what JSON.stringify writes: what its toJSON returns, else
   * its own enumerable fields, inherited ones and parameter properties
   * included; an accessor lives on the prototype, and a #private field is no
   * property.
   */
  #serializeClass(node: ClassDeclaration): DerivedType {
    const className = node.name?.text;
    if (className === undefined || className === '') {
      throw new Error('Class has no name');
    }
    const mappedClass = this.#types[className];
    if (mappedClass) {
      return this.#mapped(mappedClass);
    }

    const instance = this.checker.getTypeAtLocation(node);
    const toJSON = this.checker.getPropertyOfType(instance, 'toJSON');
    const [serializer, ...overloads] = toJSON
      ? this.checker.getTypeOfSymbol(toJSON).getCallSignatures()
      : [];
    if (serializer && overloads.length === 0) {
      return this.serializeType(
        this.checker.getReturnTypeOfSignature(serializer),
      );
    }
    const classSymbol = instance.getSymbol();
    if (!classSymbol) {
      throw new Error(`Class ${className} has no symbol`);
    }
    const name = this.claim(className, {
      kind: 'declaration',
      symbol: classSymbol,
    });
    if (this.collector[name] === undefined) {
      this.collector[name] = {};
      const members: DerivedProps = {};
      for (const symbol of this.checker.getPropertiesOfType(instance)) {
        if (
          symbol.flags & SymbolFlags.Accessor ||
          symbol.name.startsWith('#') ||
          !this.writesMember(symbol)
        ) {
          continue;
        }
        members[symbol.name] = this.#documented(
          symbol,
          this.serializeType(this.checker.getTypeOfSymbol(symbol)),
        );
      }
      this.collector[name] = sortObjectKeys(members);
    }
    return {
      [deriveSymbol]: true,
      optional: false,
      [$types]: [`#/components/schemas/${name}`],
    };
  }
}
