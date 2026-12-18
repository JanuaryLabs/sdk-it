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
  CallExpression,
  Expression,
  FunctionExpression,
  Node,
  ObjectLiteralElementLike,
  ObjectLiteralExpression,
  ParameterDeclaration,
  SourceFile,
} from '@typescript/native/ast';
import {
  isArrowFunction,
  isBlock,
  isCallExpression,
  isElementAccessExpression,
  isFunctionExpression,
  isFunctionLike,
  isIdentifier,
  isImportDeclaration,
  isNamedImports,
  isNamespaceImport,
  isObjectBindingPattern,
  isObjectLiteralExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isReturnStatement,
  isSpreadAssignment,
  isStringLiteral,
} from '@typescript/native/ast/is';
import { API } from '@typescript/native/sync';
import { join } from 'node:path';

import {
  OuterExpressionKinds,
  skipOuterExpressions,
} from '@sdk-it/core/outer-expressions.js';

const name = 'use-field-builder';

const SOURCE_FILE = /\.[cm]?tsx?$/;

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

/** A field object of an inline selector: its rewrite, or why it has none. */
type Rewrite =
  | { kind: 'rewritten'; changes: StringChange[] }
  | { kind: 'left'; reason: string };

/** The call's text up to the schema, or why a select has no call. */
type Head = { kind: 'head'; text: string } | { kind: 'left'; reason: string };

/** A selector's parameter: which of payload's sources an expression of the selector names. */
abstract class SelectorParameter {
  abstract source(expression: Expression): Source | undefined;

  /** `<source>('<name>', ` for one named value, or `<source>(` for the whole body. */
  head(select: Expression): Head {
    const whole = this.source(select);
    if (whole === 'body') return { kind: 'head', text: `${select.getText()}(` };
    if (whole !== undefined) {
      return {
        kind: 'left',
        reason: `select reads all of ${select.getText()}, and the field builder reads one value of ${whole} by its name`,
      };
    }
    if (
      isPropertyAccessExpression(select) &&
      select.questionDotToken === undefined &&
      isIdentifier(select.name) &&
      this.source(select.expression) !== undefined
    ) {
      return {
        kind: 'head',
        text: `${select.expression.getText()}('${select.name.text}', `,
      };
    }
    if (
      isElementAccessExpression(select) &&
      select.questionDotToken === undefined &&
      this.source(select.expression) !== undefined
    ) {
      return {
        kind: 'head',
        text: `${select.expression.getText()}(${select.argumentExpression.getText()}, `,
      };
    }
    return {
      kind: 'left',
      reason: `select is ${select.getText()}, which is none of <source>.<name>, <source>['<name>'] or the whole body of the selector's parameter`,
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
  "Rewrite each { select, against } field of validate() by hand: { select: payload.<source>.<name>, against: schema } and { select: payload.<source>['<name>'], against: schema } are payload.<source>('<name>', schema), and { select: payload.body, against: schema } is payload.body(schema), for the sources params, query, queries, headers and body; a refinement or chained call goes inside the schema argument.";

/**
 * validate() of @sdk-it/hono reads each field with a `payload` method that
 * returns its schema (`payload.query('page', schema)`), not a
 * `{ select, against }` object. In each TypeScript file that imports
 * `validate` or `openapi` from `@sdk-it/hono` or `@sdk-it/hono/runtime`, the
 * fields of the object that an inline selector returns are rewritten. The
 * schema's text stays where it is, so its comments and its layout stay; a
 * comment of the field object outside its two values moves above the field.
 * Each `{ select, against }` object of such a file that is left is a next
 * step, by file and line, with the rule to rewrite it by hand.
 */
export default async function useFieldBuilder(
  tree: Tree,
): Promise<MigrationReturnObject> {
  const left: string[] = [];
  using api = new API();
  visitNotIgnoredFiles(tree, '', (path) => {
    if (!SOURCE_FILE.test(path)) return;
    const before = tree.read(path, 'utf8');
    // A file that never names the package cannot import validate from it, so
    // it is not parsed.
    if (before === null || !before.includes('@sdk-it/hono')) return;
    using retained = api.createSourceFile(join(tree.root, path), before);
    const source = retained.sourceFile;
    const validators = importedValidators(source);
    if (validators.names.size + validators.namespaces.size === 0) return;

    const rewrites = new Map<ObjectLiteralExpression, Rewrite>();
    const visit = (node: Node): void => {
      if (isCallExpression(node) && isValidateCall(node, validators)) {
        for (const [field, rewrite] of selectorFields(node, source)) {
          rewrites.set(field, rewrite);
        }
      }
      node.forEachChild(visit);
    };
    visit(source);

    const changes: StringChange[] = [];
    for (const field of selectAgainstObjects(source)) {
      const rewrite = rewrites.get(field) ?? {
        kind: 'left',
        reason:
          'it is not a field of the object that an inline validate() selector returns',
      };
      if (rewrite.kind === 'rewritten') {
        changes.push(...rewrite.changes);
        continue;
      }
      const line =
        source.getLineAndCharacterOfPosition(field.getStart(source)).line + 1;
      left.push(`${name}: ${path}:${line}: ${rewrite.reason}`);
    }
    if (changes.length > 0) {
      tree.write(path, applyChangesToString(before, changes));
    }
  });
  await formatFiles(tree);
  if (left.length === 0) return { skipAgentic: true };
  const steps = [rule, ...left];
  return { nextSteps: steps, agentContext: steps };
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

/** The `{ select, against }` fields of a validate() call's inline selector, each with its rewrite. */
function selectorFields(
  call: CallExpression,
  source: SourceFile,
): Map<ObjectLiteralExpression, Rewrite> {
  const fields = new Map<ObjectLiteralExpression, Rewrite>();
  const last = call.arguments.at(-1);
  if (last === undefined) return fields;
  const selector = skipOuterExpressions(last, OuterExpressionKinds.Parentheses);
  if (!isArrowFunction(selector) && !isFunctionExpression(selector)) {
    return fields;
  }
  const parameter = readParameter(selector.parameters[0]);
  for (const returned of returnedObjects(selector)) {
    for (const property of returned.properties) {
      if (!isPropertyAssignment(property)) continue;
      const field = skipOuterExpressions(
        property.initializer,
        OuterExpressionKinds.Parentheses,
      );
      if (!isObjectLiteralExpression(field) || !isSelectAgainst(field)) {
        continue;
      }
      fields.set(
        field,
        typeof parameter === 'string'
          ? { kind: 'left', reason: parameter }
          : rewrite(field, property, parameter, source),
      );
    }
  }
  return fields;
}

/** The selector's parameter, or why it names no source. */
function readParameter(
  parameter: ParameterDeclaration | undefined,
): SelectorParameter | string {
  if (parameter === undefined) {
    return 'the selector has no parameter, so its select reads no payload source';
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

/** Each object literal that the selector returns: its concise body, or a `return` of its own body. */
function returnedObjects(
  selector: ArrowFunction | FunctionExpression,
): ObjectLiteralExpression[] {
  const body = selector.body;
  if (!isBlock(body)) {
    const value = skipOuterExpressions(body, OuterExpressionKinds.Parentheses);
    return isObjectLiteralExpression(value) ? [value] : [];
  }
  const objects: ObjectLiteralExpression[] = [];
  const visit = (node: Node): void => {
    if (isFunctionLike(node)) return;
    if (isReturnStatement(node) && node.expression !== undefined) {
      const value = skipOuterExpressions(
        node.expression,
        OuterExpressionKinds.Parentheses,
      );
      if (isObjectLiteralExpression(value)) objects.push(value);
    }
    node.forEachChild(visit);
  };
  body.forEachChild(visit);
  return objects;
}

/**
 * `{ select: <source>.<name>, against: schema }` as `<source>('<name>', schema)`:
 * the text from the object's `{` to the schema becomes the call's head, the
 * text after the schema to the object's `}` becomes `)`, and each comment in
 * either goes above the field.
 */
function rewrite(
  field: ObjectLiteralExpression,
  property: ObjectLiteralElementLike,
  parameter: SelectorParameter,
  source: SourceFile,
): Rewrite {
  const [first, second] = field.properties;
  if (
    field.properties.length !== 2 ||
    first === undefined ||
    second === undefined ||
    !isPropertyAssignment(first) ||
    !isPropertyAssignment(second)
  ) {
    return {
      kind: 'left',
      reason:
        'the field object holds more than `select: …` and `against: …`, so it has no one call to become',
    };
  }
  const [select, against] =
    propertyKey(first) === 'select'
      ? [first.initializer, second.initializer]
      : [second.initializer, first.initializer];
  const head = parameter.head(select);
  if (head.kind === 'left') return head;

  const text = source.text;
  const start = field.getStart(source);
  const schemaStart = against.getStart(source);
  const schemaEnd = against.getEnd();
  const end = field.getEnd();
  const selectStart = select.getStart(source);
  const selectEnd = select.getEnd();
  const spans: readonly (readonly [number, number])[] = [
    [start, schemaStart],
    [schemaEnd, end],
  ];
  const gaps = spans.map(([from, to]) =>
    from <= selectStart && selectEnd <= to
      ? text.slice(from, selectStart) + text.slice(selectEnd, to)
      : text.slice(from, to),
  );
  // Outside the two values only punctuation, the two keys and whitespace
  // remain, so a comment marker there opens a comment.
  const comments = gaps.flatMap(
    (gap) => gap.match(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g) ?? [],
  );
  const changes: StringChange[] = [
    { type: ChangeType.Delete, start, length: schemaStart - start },
    { type: ChangeType.Insert, index: start, text: head.text },
    { type: ChangeType.Delete, start: schemaEnd, length: end - schemaEnd },
    { type: ChangeType.Insert, index: schemaEnd, text: ')' },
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

/** Each object literal of the file with both a `select` and an `against` property. */
function selectAgainstObjects(source: SourceFile): ObjectLiteralExpression[] {
  const objects: ObjectLiteralExpression[] = [];
  const visit = (node: Node): void => {
    if (isObjectLiteralExpression(node) && isSelectAgainst(node)) {
      objects.push(node);
    }
    node.forEachChild(visit);
  };
  visit(source);
  return objects;
}

function isSelectAgainst(object: ObjectLiteralExpression): boolean {
  const keys = new Set(object.properties.map(propertyKey));
  return keys.has('select') && keys.has('against');
}

function propertyKey(property: ObjectLiteralElementLike): string | undefined {
  if (isSpreadAssignment(property)) return undefined;
  const key = property.name;
  return isIdentifier(key) || isStringLiteral(key) ? key.text : undefined;
}

function isSource(text: string): text is Source {
  return SOURCES.has(text);
}
