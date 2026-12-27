import {
  ChangeType,
  type MigrationReturnObject,
  type StringChange,
  type Tree,
  applyChangesToString,
  formatFiles,
  visitNotIgnoredFiles,
} from '@nx/devkit';
import type {
  ArrowFunction,
  BindingName,
  CallExpression,
  Expression,
  FunctionExpression,
  Node,
  ObjectLiteralElementLike,
  ParameterDeclaration,
  SourceFile,
} from '@typescript/native/ast';
import {
  isArrowFunction,
  isBlock,
  isCallExpression,
  isFunctionExpression,
  isFunctionLike,
  isIdentifier,
  isImportDeclaration,
  isNamedImports,
  isNamespaceImport,
  isObjectBindingPattern,
  isObjectLiteralExpression,
  isParameterDeclaration,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isReturnStatement,
  isSpreadAssignment,
  isSpreadElement,
  isStringLiteral,
} from '@typescript/native/ast/is';
import { API } from '@typescript/native/sync';
import { join } from 'node:path';

import {
  OuterExpressionKinds,
  skipOuterExpressions,
} from '@sdk-it/core/outer-expressions.js';

const name = 'use-select-against';

const SOURCE_FILE = /\.[cm]?tsx?$/;

const IDENTIFIER_NAME = /^[\p{ID_Start}_$][\p{ID_Continue}$\u200C\u200D]*$/u;

const SPECIFIERS = new Set(['@sdk-it/hono', '@sdk-it/hono/runtime']);

/** `openapi` is the same function as `validate`. */
const VALIDATORS = new Set(['validate', 'openapi']);

type Source = 'body' | 'query' | 'queries' | 'params' | 'headers';

const SOURCES: ReadonlySet<string> = new Set<Source>([
  'body',
  'query',
  'queries',
  'params',
  'headers',
]);

const NOT_A_SOURCE_CALL =
  "the field's value is not a direct call of a source of the selector's parameter";

/** A part of an inline selector: its rewrite, or why it has none. */
type Rewrite =
  | { kind: 'rewritten'; changes: StringChange[] }
  | { kind: 'left'; reason: string };

/** The parts of a payload call that its field object holds, or why it has none. */
type Field =
  | { kind: 'field'; select: string; name?: Expression; against: Expression }
  | { kind: 'left'; reason: string };

/** A selector's parameter: which of payload's sources an expression of the selector names. */
abstract class SelectorParameter {
  abstract source(expression: Expression): Source | undefined;

  /** The select and the schema of `<source>('<name>', schema)` or `<source>(schema)`. */
  field(call: CallExpression): Field {
    const callee = call.expression;
    const source = this.source(callee);
    if (source === undefined || call.questionDotToken !== undefined) {
      return { kind: 'left', reason: NOT_A_SOURCE_CALL };
    }
    if (call.typeArguments !== undefined) {
      return {
        kind: 'left',
        reason: `the ${source} call has type arguments, and a { select, against } field takes none`,
      };
    }
    const [first, second] = call.arguments;
    if (
      first === undefined ||
      call.arguments.length > 2 ||
      call.arguments.some(isSpreadElement)
    ) {
      return {
        kind: 'left',
        reason: `the ${source} call's arguments are neither a name and a schema nor one schema`,
      };
    }
    if (second !== undefined) {
      return {
        kind: 'field',
        select: `${callee.getText()}${access(first)}`,
        name: first,
        against: second,
      };
    }
    if (source === 'body') {
      return { kind: 'field', select: callee.getText(), against: first };
    }
    return {
      kind: 'left',
      reason: `the ${source} call has one argument, and only body is read whole`,
    };
  }
}

/** `(payload) => …`: a source is `payload.<source>`. */
class NamedParameter extends SelectorParameter {
  readonly #name: string;

  constructor(name: string) {
    super();
    this.#name = name;
  }

  source(expression: Expression): Source | undefined {
    if (
      isPropertyAccessExpression(expression) &&
      expression.questionDotToken === undefined &&
      isIdentifier(expression.expression) &&
      expression.expression.text === this.#name &&
      isIdentifier(expression.name) &&
      isSource(expression.name.text)
    ) {
      return expression.name.text;
    }
    return undefined;
  }
}

/** `({ query, body: fields }) => …`: a source is one of the destructured locals. */
class DestructuredParameter extends SelectorParameter {
  readonly #locals: ReadonlyMap<string, Source>;

  constructor(locals: ReadonlyMap<string, Source>) {
    super();
    this.#locals = locals;
  }

  source(expression: Expression): Source | undefined {
    return isIdentifier(expression)
      ? this.#locals.get(expression.text)
      : undefined;
  }
}

const rule =
  "Rewrite each payload call of validate() by hand: payload.<source>('<name>', schema) is { select: payload.<source>.<name>, against: schema }, or { select: payload.<source>['<name>'], against: schema } when the name is no identifier, and payload.body(schema) is { select: payload.body, against: schema }, for the sources params, query, queries, headers and body.";

/**
 * validate() of @sdk-it/hono reads each field from a `{ select, against }`
 * object, not from a `payload` method (`payload.query('page', schema)`). In
 * each TypeScript file that imports `validate` or `openapi` from
 * `@sdk-it/hono` or `@sdk-it/hono/runtime`, `rewriteSource` rewrites the
 * fields of the object that an inline selector returns. Each part of a
 * selector that is left is a next step, by file and line, with the rule to
 * rewrite it by hand.
 */
export default async function useSelectAgainst(
  tree: Tree,
): Promise<MigrationReturnObject> {
  const left: string[] = [];
  visitNotIgnoredFiles(tree, '', (path) => {
    if (!SOURCE_FILE.test(path)) return;
    const before = tree.read(path, 'utf8');
    if (before === null) return;
    const rewritten = rewriteSource(join(tree.root, path), before);
    if (rewritten.text !== before) tree.write(path, rewritten.text);
    for (const { line, reason } of rewritten.left) {
      left.push(`${name}: ${path}:${line}: ${reason}`);
    }
  });
  await formatFiles(tree);
  if (left.length === 0) return { skipAgentic: true };
  const steps = [rule, ...left];
  return { nextSteps: steps, agentContext: steps };
}

/**
 * The text of one file with each payload call that is a field of an inline
 * selector as `{ select, against }`, and the line of each part it leaves. The
 * schema's text stays where it is, so its comments and its layout stay; a
 * comment of the call outside its arguments moves above the field.
 */
function rewriteSource(
  fileName: string,
  text: string,
): { text: string; left: Array<{ line: number; reason: string }> } {
  // A file that never names the package cannot import validate from it, so
  // it starts no compiler.
  if (!text.includes('@sdk-it/hono')) return { text, left: [] };
  using api = new API();
  using retained = api.createSourceFile(fileName, text);
  const source = retained.sourceFile;
  const validators = importedValidators(source);

  const changes: StringChange[] = [];
  const left: Array<{ line: number; reason: string }> = [];
  const visit = (node: Node): void => {
    if (isCallExpression(node) && isValidateCall(node, validators)) {
      for (const [part, rewrite] of selectorParts(node, source)) {
        if (rewrite.kind === 'rewritten') {
          changes.push(...rewrite.changes);
          continue;
        }
        const start = part.getStart(source);
        left.push({
          line: source.getLineAndCharacterOfPosition(start).line + 1,
          reason: rewrite.reason,
        });
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  return { text: applyChangesToString(text, changes), left };
}

interface Validators {
  /** Local names bound to validate or openapi. */
  names: ReadonlySet<string>;
  /** Local names of `import * as x` of the package. */
  namespaces: ReadonlySet<string>;
}

function importedValidators(source: SourceFile): Validators {
  const names = new Set<string>();
  const namespaces = new Set<string>();
  for (const statement of source.statements) {
    if (
      !isImportDeclaration(statement) ||
      !isStringLiteral(statement.moduleSpecifier) ||
      !SPECIFIERS.has(statement.moduleSpecifier.text)
    ) {
      continue;
    }
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined) continue;
    if (isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text);
    } else if (isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        if (VALIDATORS.has((element.propertyName ?? element.name).text)) {
          names.add(element.name.text);
        }
      }
    }
  }
  return { names, namespaces };
}

function isValidateCall(call: CallExpression, validators: Validators): boolean {
  const callee = call.expression;
  if (isIdentifier(callee)) return validators.names.has(callee.text);
  return (
    isPropertyAccessExpression(callee) &&
    isIdentifier(callee.expression) &&
    validators.namespaces.has(callee.expression.text) &&
    isIdentifier(callee.name) &&
    VALIDATORS.has(callee.name.text)
  );
}

/** The parts of a validate() call's selector that are not `{ select, against }` yet, in source order, each with its rewrite. */
function selectorParts(
  call: CallExpression,
  source: SourceFile,
): Map<Node, Rewrite> {
  const last = call.arguments.at(-1);
  // validate('application/json') is a call that is still being written.
  if (last === undefined || isStringLiteral(last)) return new Map();
  const selector = skipOuterExpressions(last, OuterExpressionKinds.Parentheses);
  if (!isArrowFunction(selector) && !isFunctionExpression(selector)) {
    return new Map([
      [
        last,
        {
          kind: 'left',
          reason:
            'the selector is not an inline function, so its fields are not read',
        },
      ],
    ]);
  }
  const parameter = readParameter(selector.parameters[0]);
  const fields = returnedFields(selector, parameter, source);

  const parts = new Map<Node, Rewrite>();
  const visit = (node: Node, rebound: ReadonlySet<string>): void => {
    const field = fields.get(node);
    if (field !== undefined) {
      parts.set(node, field);
      if (field.kind === 'left') return;
    } else if (
      typeof parameter !== 'string' &&
      isCallExpression(node) &&
      parameter.source(node.expression) !== undefined &&
      !rebound.has(rootName(node.expression))
    ) {
      parts.set(node, {
        kind: 'left',
        reason:
          'the payload call is not the value of a field of the object that the selector returns',
      });
      return;
    }
    // No type checker is loaded, so a nested function's parameter list alone
    // says which names are no longer the selector's.
    const inner = isFunctionLike(node)
      ? rebound.union(
          new Set(
            node.parameters
              .filter(isParameterDeclaration)
              .flatMap((nested) => boundNames(nested.name)),
          ),
        )
      : rebound;
    node.forEachChild((child) => visit(child, inner));
  };
  visit(selector.body, new Set());
  return parts;
}

/** The local that a source is read from: `payload` of `payload.body`, `body` of a destructured `body`. */
function rootName(callee: Expression): string {
  return isPropertyAccessExpression(callee)
    ? rootName(callee.expression)
    : callee.getText();
}

/** Each name that a parameter binds, at any depth of its destructuring. */
function boundNames(binding: BindingName): string[] {
  if (isIdentifier(binding)) return [binding.text];
  // A hole of an array pattern is an element with no name.
  return binding.elements.flatMap((element) =>
    element.name === undefined ? [] : boundNames(element.name),
  );
}

/** Each value that the selector returns, by its fields: a field that is an object literal is no payload call, so it has no entry. */
function returnedFields(
  selector: ArrowFunction | FunctionExpression,
  parameter: SelectorParameter | string,
  source: SourceFile,
): Map<Node, Rewrite> {
  const fields = new Map<Node, Rewrite>();
  for (const returned of returnedValues(selector)) {
    if (!isObjectLiteralExpression(returned)) {
      fields.set(returned, {
        kind: 'left',
        reason:
          'the selector returns a value that is not an object literal, so its fields are not read',
      });
      continue;
    }
    for (const property of returned.properties) {
      if (!isPropertyAssignment(property)) {
        fields.set(property, {
          kind: 'left',
          reason: isSpreadAssignment(property)
            ? 'the selector spreads a value into its fields, so the fields of that value are not read'
            : 'the field has no value of its own here, so its payload call is not read',
        });
        continue;
      }
      const value = skipOuterExpressions(
        property.initializer,
        OuterExpressionKinds.Parentheses,
      );
      if (isObjectLiteralExpression(value)) continue;
      fields.set(value, rewrite(value, property, parameter, source));
    }
  }
  return fields;
}

/** The selector's parameter, or why it names no source. */
function readParameter(
  parameter: ParameterDeclaration | undefined,
): SelectorParameter | string {
  if (parameter === undefined) {
    return 'the selector has no parameter, so its field calls no payload source';
  }
  const binding = parameter.name;
  if (isIdentifier(binding)) return new NamedParameter(binding.text);
  if (!isObjectBindingPattern(binding)) {
    return "the selector's parameter is neither a name nor a destructuring of payload's sources";
  }
  const locals = new Map<string, Source>();
  for (const element of binding.elements) {
    const key = element.propertyName ?? element.name;
    if (
      element.dotDotDotToken !== undefined ||
      element.initializer !== undefined ||
      element.name === undefined ||
      !isIdentifier(element.name) ||
      key === undefined ||
      !(isIdentifier(key) || isStringLiteral(key)) ||
      !isSource(key.text)
    ) {
      return `the selector's parameter destructures ${element.getText()}, which is not one of payload's sources`;
    }
    locals.set(element.name.text, key.text);
  }
  return new DestructuredParameter(locals);
}

/** Each value that the selector returns: its concise body, or a `return` of its own body. */
function returnedValues(
  selector: ArrowFunction | FunctionExpression,
): Expression[] {
  const body = selector.body;
  if (!isBlock(body)) {
    return [skipOuterExpressions(body, OuterExpressionKinds.Parentheses)];
  }
  const values: Expression[] = [];
  const visit = (node: Node): void => {
    if (isFunctionLike(node)) return;
    if (isReturnStatement(node) && node.expression !== undefined) {
      values.push(
        skipOuterExpressions(node.expression, OuterExpressionKinds.Parentheses),
      );
    }
    node.forEachChild(visit);
  };
  body.forEachChild(visit);
  return values;
}

/**
 * `<source>('<name>', schema)` as `{ select: <source>.<name>, against: schema }`:
 * the text from the call's start to the schema becomes the object's head, the
 * text after the schema to the call's `)` becomes ` }`, and each comment in
 * either goes above the field.
 */
function rewrite(
  value: Expression,
  property: ObjectLiteralElementLike,
  parameter: SelectorParameter | string,
  source: SourceFile,
): Rewrite {
  if (typeof parameter === 'string') return { kind: 'left', reason: parameter };
  if (!isCallExpression(value)) {
    return { kind: 'left', reason: NOT_A_SOURCE_CALL };
  }
  const field = parameter.field(value);
  if (field.kind === 'left') return field;

  const text = source.text;
  const start = value.getStart(source);
  const schemaStart = field.against.getStart(source);
  const schemaEnd = field.against.getEnd();
  const end = value.getEnd();
  const calleeEnd = value.expression.getEnd();
  const gaps = [
    ...(field.name === undefined
      ? [text.slice(calleeEnd, schemaStart)]
      : [
          text.slice(calleeEnd, field.name.getStart(source)),
          text.slice(field.name.getEnd(), schemaStart),
        ]),
    text.slice(schemaEnd, end),
  ];
  // Outside the callee and the arguments only punctuation and whitespace
  // remain, so a comment marker there opens a comment.
  const comments = gaps.flatMap(
    (gap) => gap.match(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g) ?? [],
  );
  const changes: StringChange[] = [
    { type: ChangeType.Delete, start, length: schemaStart - start },
    {
      type: ChangeType.Insert,
      index: start,
      text: `{ select: ${field.select}, against: `,
    },
    { type: ChangeType.Delete, start: schemaEnd, length: end - schemaEnd },
    { type: ChangeType.Insert, index: schemaEnd, text: ' }' },
  ];
  if (comments.length > 0) {
    const index = property.getStart(source);
    const lineStart = text.lastIndexOf('\n', index - 1) + 1;
    const before = text.slice(lineStart, index);
    const indent = before.trim() === '' ? before : '';
    changes.push({
      type: ChangeType.Insert,
      index,
      text: comments.map((comment) => `${comment}\n${indent}`).join(''),
    });
  }
  return { kind: 'rewritten', changes };
}

/** `.name` for a string literal that is an identifier name, else `[<the argument's own text>]`. */
function access(argument: Expression): string {
  return isStringLiteral(argument) && IDENTIFIER_NAME.test(argument.text)
    ? `.${argument.text}`
    : `[${argument.getText()}]`;
}

function isSource(text: string): text is Source {
  return SOURCES.has(text);
}
