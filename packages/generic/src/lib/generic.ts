import {
  type ArrowFunction,
  type CallExpression,
  type Expression,
  type Identifier,
  type LeftHandSideExpression,
  type Node,
  NodeFlags,
  type ObjectLiteralElementLike,
  type PropertyAccessExpression,
  SyntaxKind,
  getJSDocTags,
  getTextOfJSDocComment,
} from '@typescript/native/ast';
import {
  findAncestor,
  isArrayLiteralExpression,
  isArrowFunction,
  isAwaitExpression,
  isBinaryExpression,
  isBindingElement,
  isBlock,
  isCallExpression as isCall,
  isConditionalExpression,
  isConstructorDeclaration,
  isElementAccessExpression,
  isEnumMember,
  isExpression,
  isFunctionDeclaration,
  isFunctionExpression,
  isGetAccessorDeclaration,
  isIdentifier,
  isMethodDeclaration,
  isNamespaceImport,
  isNewExpression,
  isObjectLiteralExpression,
  isOmittedExpression,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isReturnStatement,
  isSetAccessorDeclaration,
  isShorthandPropertyAssignment,
  isSpreadElement,
  isStringLiteral,
  isStringLiteralLikeNode,
  isThrowStatement,
  isVariableDeclaration,
  isVariableDeclarationList,
} from '@typescript/native/ast/is';
import {
  type Checker,
  SymbolFlags,
  type Symbol as TsSymbol,
  formatDiagnostics,
} from '@typescript/native/sync';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { debuglog } from 'node:util';
import type {
  PathsObject,
  SchemaObject,
  SecurityRequirementObject,
} from 'openapi3-ts/oas31';
import { camelcase } from 'stringcase';

import {
  type DeclaredReturn,
  type FunctionWithBody,
  type OpenAPIComponentsObject,
  Paths,
  type ResponseAnalyzer,
  type ResponseItem,
  type ResponseScope,
  type ReturnedValueAnalyzer,
  type Selector,
  type SemanticSource,
  ZodEvaluator,
  isHttpMethod,
  isSemanticSource,
  toSchema,
} from '@sdk-it/core';
import {
  TypeDeriver,
  UnresolvedTypeError,
  nodeLocation,
  referencedSymbol,
} from '@sdk-it/core/deriver.js';
import {
  isOuterExpression,
  skipOuterExpressions,
} from '@sdk-it/core/outer-expressions.js';
import {
  type AnalysisProgram,
  type AnalysisProject,
  sourceFiles,
} from '@sdk-it/core/program.js';
import type {
  ConstructedErrorReader,
  FactoryErrorReader,
  ThrownErrorReader,
} from '@sdk-it/core/thrown.js';

import { AgainstBindings } from './against-bindings.ts';
import type { ErrorReaders } from './constructor-members.ts';
import {
  ErrorHandler,
  type Respond,
  type ResponseToken,
  caughtError,
  throwSite,
  thrownType,
} from './error-handler.ts';
import { ModuleExports } from './module-exports.ts';

export interface MiddlewareSecurityRule {
  middleware: {
    import: string;
    from: string;
  };
  security: SecurityRequirementObject[];
  values?: {
    scheme: string;
    argument: number;
    mode: 'any' | 'all';
  };
}

function resolvedSymbol(
  expression: LeftHandSideExpression,
  typeChecker: Checker,
) {
  const location = isPropertyAccessExpression(expression)
    ? expression.name
    : expression;
  return referencedSymbol(location, typeChecker);
}

/**
 * Symlinked working directories (macOS `/tmp` -> `/private/tmp`) and Windows
 * drive-letter casing make two spellings of the same file compare unequal.
 */
function realPath(path: string) {
  const resolved = resolve(path);
  try {
    return realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

function matchesMiddleware(
  symbol: TsSymbol | undefined,
  middleware: MiddlewareSecurityRule['middleware'],
) {
  if (symbol?.name !== middleware.import) {
    return false;
  }
  const from = realPath(middleware.from);
  return symbol.declarations.some((handle) => {
    const fileName = handle.resolve()?.getSourceFile().fileName;
    return fileName !== undefined && realPath(fileName) === from;
  });
}

interface SecurityAnalysis {
  rules: readonly MiddlewareSecurityRule[];
  matched: Set<MiddlewareSecurityRule>;
}

function middlewareSecurity(
  args: readonly Expression[],
  security: SecurityAnalysis,
  typeChecker: Checker,
): SecurityRequirementObject[] {
  let requirements: SecurityRequirementObject[] | undefined;
  for (const arg of args) {
    const call = isCall(arg) ? arg : undefined;
    const reference = call ? call.expression : arg;
    if (!isIdentifier(reference) && !isPropertyAccessExpression(reference)) {
      continue;
    }
    const symbol = resolvedSymbol(reference, typeChecker);
    const rule = security.rules.find(({ middleware }) =>
      matchesMiddleware(symbol, middleware),
    );
    if (!rule) {
      continue;
    }
    security.matched.add(rule);
    if (rule.values && !call) {
      throw new TypeError(
        `Security middleware ${rule.middleware.import} must be called so argument ${rule.values.argument} can be read\n  at ${nodeLocation(arg)}`,
      );
    }
    const requirement =
      rule.values && call
        ? securityWithValues(call, rule, rule.values, typeChecker)
        : structuredClone(rule.security);
    requirements = requirements
      ? andSecurity(requirements, requirement)
      : requirement;
  }
  return requirements ?? [];
}

function securityWithValues(
  call: CallExpression,
  rule: MiddlewareSecurityRule,
  valuesConfig: NonNullable<MiddlewareSecurityRule['values']>,
  typeChecker: Checker,
) {
  const expression = call.arguments[valuesConfig.argument];
  if (!expression) {
    throw new TypeError(
      `Security middleware ${rule.middleware.import} requires argument ${valuesConfig.argument}`,
    );
  }
  const resolved = constantStrings(expression, typeChecker);
  if (!resolved) {
    throw new TypeError(
      `Could not statically resolve security values at ${nodeLocation(expression)}`,
    );
  }
  if (resolved.length === 0) {
    return structuredClone(rule.security);
  }
  const values = [...new Set(resolved)];
  return rule.security.flatMap((requirement) => {
    const existing = requirement[valuesConfig.scheme];
    if (!existing) {
      throw new TypeError(
        `Security scheme ${valuesConfig.scheme} is not present in the middleware requirement`,
      );
    }
    if (valuesConfig.mode === 'all') {
      return [
        {
          ...structuredClone(requirement),
          [valuesConfig.scheme]: [...new Set([...existing, ...values])],
        },
      ];
    }
    return values.map((value) => ({
      ...structuredClone(requirement),
      [valuesConfig.scheme]: [...new Set([...existing, value])],
    }));
  });
}

function constantStrings(
  expression: Expression,
  typeChecker: Checker,
  visited = new Set<Node>(),
): string[] | undefined {
  expression = skipOuterExpressions(expression);
  if (isStringLiteralLikeNode(expression)) {
    return [expression.text];
  }
  if (isArrayLiteralExpression(expression)) {
    const result: string[] = [];
    for (const element of expression.elements) {
      if (isOmittedExpression(element)) {
        continue;
      }
      const values = constantStrings(
        isSpreadElement(element) ? element.expression : element,
        typeChecker,
        visited,
      );
      if (!values) {
        return undefined;
      }
      result.push(...values);
    }
    return result;
  }
  if (isPropertyAccessExpression(expression)) {
    const value = typeChecker.getConstantValue(expression);
    if (typeof value === 'string') {
      return [value];
    }
  }
  if (isIdentifier(expression) || isPropertyAccessExpression(expression)) {
    const symbol = resolvedSymbol(expression, typeChecker);
    for (const handle of symbol?.declarations ?? []) {
      const declaration = handle.resolve();
      // `visited` tracks the current recursion path, not everything ever seen,
      // so the same constant can be referenced more than once in one expression.
      if (!declaration || visited.has(declaration)) {
        continue;
      }
      visited.add(declaration);
      try {
        if (
          (isVariableDeclaration(declaration) || isEnumMember(declaration)) &&
          declaration.initializer
        ) {
          const values = constantStrings(
            declaration.initializer,
            typeChecker,
            visited,
          );
          if (values) {
            return values;
          }
        }
      } finally {
        visited.delete(declaration);
      }
    }
  }
  return undefined;
}

function andSecurity(
  left: SecurityRequirementObject[],
  right: SecurityRequirementObject[],
) {
  const combined = left.flatMap((leftRequirement) =>
    right.map((rightRequirement) => {
      const requirement = structuredClone(leftRequirement);
      for (const [scheme, values] of Object.entries(rightRequirement)) {
        requirement[scheme] = [
          ...new Set([...(requirement[scheme] ?? []), ...values]),
        ];
      }
      return requirement;
    }),
  );
  return [
    ...new Map(
      combined.map((requirement) => [requirementKey(requirement), requirement]),
    ).values(),
  ];
}

/**
 * Scheme and value order carry no meaning in a security requirement, so the
 * identity key has to ignore both.
 */
function requirementKey(requirement: SecurityRequirementObject) {
  return JSON.stringify(
    Object.entries(requirement)
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([scheme, scopes]) => [scheme, scopes.toSorted()]),
  );
}

/**
 * The calls whose value a returned expression passes on as the response:
 * through await, parentheses, type assertions, satisfies and non-null, and
 * both branches of a conditional.
 */
function returnedCalls(expression: Expression): CallExpression[] {
  if (isAwaitExpression(expression) || isOuterExpression(expression)) {
    return returnedCalls(expression.expression);
  }
  if (isConditionalExpression(expression)) {
    return [
      ...returnedCalls(expression.whenTrue),
      ...returnedCalls(expression.whenFalse),
    ];
  }
  return isCall(expression) ? [expression] : [];
}

/**
 * Collects the tokens that become a handler's responses. In returned mode a
 * return statement is a response; in discarded mode only throws are, because
 * the caller drops the value. A call is followed in returned mode only when
 * its value is returned, so a helper that the handler calls for its side
 * effects adds its throws but never its returns. With `value`, `node` is an
 * expression the function returns.
 */
function returnTokens(node: Node, typeChecker: Checker, value = false) {
  const tokens: ResponseToken[] = [];
  const maxDepth = 5;
  // A function is read once per mode: a discarded visit skips its returns,
  // so a later returned call to it must read it again.
  const visitedFunctions = {
    returned: new Set<Node>(),
    discarded: new Set<Node>(),
  };

  const follow = (
    callExpression: CallExpression,
    depth: number,
    returned: boolean,
  ): void => {
    if (depth >= maxDepth) {
      return;
    }

    let symbol: TsSymbol | undefined;
    if (isIdentifier(callExpression.expression)) {
      symbol = referencedSymbol(callExpression.expression, typeChecker);
    } else if (isPropertyAccessExpression(callExpression.expression)) {
      symbol = referencedSymbol(callExpression.expression.name, typeChecker);
    }

    // Only source the program reads has a body to follow: a package that
    // ships declarations does not, one read through @sdk-it/source does.
    if (!symbol) {
      return;
    }
    const visited = returned
      ? visitedFunctions.returned
      : visitedFunctions.discarded;
    for (const handle of symbol.declarations) {
      const declaration = handle.resolve();
      if (!declaration || visited.has(declaration)) {
        continue;
      }
      if (isFunctionWithBody(declaration)) {
        visited.add(declaration);
        visitor(declaration.body, depth + 1, returned);
      }
    }
  };

  /**
   * Adds a token for each error a throw can throw: through parentheses, type
   * assertions and const bindings, and each operand of ??, || and a
   * conditional, since any of them may be the thrown value.
   */
  const visitThrown = (thrown: Expression, visited: Set<Node>): void => {
    const expression = skipOuterExpressions(thrown);
    const initializer = constInitializer(expression, typeChecker);
    if (initializer && !visited.has(initializer)) {
      visited.add(initializer);
      visitThrown(initializer, visited);
      return;
    }
    if (
      isBinaryExpression(expression) &&
      (expression.operatorToken.kind === SyntaxKind.QuestionQuestionToken ||
        expression.operatorToken.kind === SyntaxKind.BarBarToken)
    ) {
      visitThrown(expression.left, visited);
      visitThrown(expression.right, visited);
    } else if (isConditionalExpression(expression)) {
      visitThrown(expression.whenTrue, visited);
      visitThrown(expression.whenFalse, visited);
    } else if (isNewExpression(expression)) {
      tokens.push({ kind: 'thrown', node: expression });
    } else if (isCall(expression)) {
      // A factory call (e.g. an error catalog entry) throws an error only when it returns a declared type.
      if (thrownType(expression, typeChecker).getSymbol()) {
        tokens.push({ kind: 'thrown', node: expression });
      }
    } else if (caughtError(expression, typeChecker)) {
      tokens.push({ kind: 'thrown', node: expression });
    }
  };

  const visitor = (node: Node, depth: number, returned: boolean): void => {
    // Skip if we've exceeded max depth
    if (depth > maxDepth) {
      return;
    }

    if (isThrowStatement(node)) {
      visitThrown(node.expression, new Set<Node>());
    }

    if (isReturnStatement(node) && node.expression) {
      visitReturned(node.expression, depth, returned);
      return;
    }

    // A concise arrow body is the function's return value: () => (c) => { ... }
    if (isArrowFunction(node) && !isBlock(node.body)) {
      for (const parameter of node.parameters) {
        visitor(parameter, depth, false);
      }
      visitReturned(node.body, depth, returned);
      return;
    }

    if (isCall(node)) {
      follow(node, depth, false);
    }

    // A nested function's returns answer its own caller, not this one.
    node.forEachChild((child) =>
      visitor(child, depth, returned && !isFunctionWithBody(child)),
    );
  };

  const visitReturned = (
    expression: Expression,
    depth: number,
    returned: boolean,
  ): void => {
    // An outer expression's value is the value itself: (c) => (c.json(x)),
    // new Response(...) satisfies Response
    if (isOuterExpression(expression)) {
      visitReturned(expression.expression, depth, returned);
      return;
    }
    if (returned && (isCall(expression) || isNewExpression(expression))) {
      tokens.push({ kind: 'returned', node: expression });
    }
    for (const call of returnedCalls(expression)) {
      follow(call, depth, returned);
    }
    // A returned function keeps the mode: return async (c, next) => { ... }
    if (isFunctionWithBody(expression)) {
      visitor(expression, depth, returned);
    } else {
      expression.forEachChild((child) => visitor(child, depth, returned));
    }
  };

  if (value && isExpression(node)) {
    visitReturned(node, 0, true);
  } else {
    visitor(node, 0, true);
  }
  return tokens;
}

/**
 * The initializer of the const `expression` names. A property access names one
 * only on a module namespace import: a structural property type can point at
 * another object's declaration.
 */
function constInitializer(
  expression: Expression,
  checker: Checker,
): Expression | undefined {
  if (
    !isIdentifier(expression) &&
    !(
      isPropertyAccessExpression(expression) &&
      checker
        .getSymbolAtLocation(expression.expression)
        ?.declarations.some(isNamespaceImport.Handle)
    )
  ) {
    return undefined;
  }
  const declaration = resolvedSymbol(
    expression,
    checker,
  )?.valueDeclaration?.resolve();
  return declaration &&
    isVariableDeclaration(declaration) &&
    isVariableDeclarationList(declaration.parent) &&
    declaration.parent.flags & NodeFlags.Const
    ? declaration.initializer
    : undefined;
}

const logger = debuglog('@sdk-it/generic');

const jsDocsTags = [
  'openapi',
  'tags',
  'description',
  'summary',
  'access',
  'tool',
  'toolDescription',
] as const;

function parseJSDocComment(node: Node) {
  let tags: string[] = [];
  let name = '';
  let description = '';
  let summary = '';
  let access = '';
  let tool = '';
  let toolDescription = '';

  for (const tag of getJSDocTags(node)) {
    const tagName = jsDocsTags.find((name) => name === tag.tagName.text);
    if (tagName === undefined) {
      continue;
    }
    const comment = getTextOfJSDocComment(tag.comment);
    if (comment === undefined) {
      continue;
    }
    switch (tagName) {
      case 'openapi':
        name = comment;
        break;
      case 'tags':
        tags = comment.split(',').map((tag) => tag.trim());
        break;
      case 'description':
        description = comment;
        break;
      case 'summary':
        summary = comment;
        break;
      case 'access':
        access = comment.trim().toLowerCase();
        break;
      case 'tool':
        tool = comment.trim();
        break;
      case 'toolDescription':
        toolDescription = comment.trim();
        break;
    }
  }
  return {
    name,
    tags,
    description,
    access,
    tool,
    toolDescription,
    summary,
  };
}

function visit(
  node: Node,
  responseAnalyzer: (
    scope: ResponseScope,
    token: ResponseToken,
  ) => ResponseItem[],
  paths: Paths,
  typeChecker: Checker,
  typeDeriver: TypeDeriver,
  bindings: AgainstBindings,
  validators: ReadonlySet<TsSymbol>,
  honoMethods: ReadonlySet<TsSymbol>,
  security?: SecurityAnalysis,
) {
  if (!isCall(node)) {
    moveOn();
    return;
  }
  const [pathArgument, ...others] = node.arguments;
  const handlerArgument = others.at(-1);
  if (
    pathArgument === undefined ||
    handlerArgument === undefined ||
    !isPropertyAccessExpression(node.expression) ||
    !isIdentifier(node.expression.name) ||
    !isHttpMethod(node.expression.name.text)
  ) {
    moveOn();
    return;
  }
  const validate = node.arguments
    .filter(isCall)
    .find((arg) => callsValidate(arg, validators, typeChecker));
  if (!validate || !callsHonoMethod(node, honoMethods, typeChecker)) {
    moveOn();
    return;
  }
  const metadata = parseJSDocComment(node.parent);
  // Skip endpoints marked as private access
  if (metadata.access === 'private') {
    moveOn();
    return;
  }
  const method = node.expression.name.text;
  const path = routePath(node, pathArgument, typeChecker);
  const handler = registeredHandler(node, handlerArgument, typeChecker);
  const operationName =
    metadata.name || camelcase(`${method} ${path.replace(/[^a-z0-9]/gi, '')}`);
  if (!validate.arguments.length) {
    moveOn();
    return;
  }

  let selector: Expression | undefined;
  let contentType: Expression | undefined;
  if (validate.arguments.length === 2) {
    contentType = validate.arguments[0];
    selector = validate.arguments[1];
  } else {
    selector = validate.arguments[0];
  }
  if (
    !selector ||
    !isArrowFunction(selector) ||
    !isParenthesizedExpression(selector.body) ||
    !isObjectLiteralExpression(selector.body.expression)
  ) {
    moveOn();
    return;
  }

  // Collect all middleware declarations for analysis
  const middlewareDeclarations: {
    node: FunctionWithBody;
    name?: string;
    factory?: true;
  }[] = [];

  // slice(1, -1) to skip first (path) and last (handler) arguments
  // and skip the validate middleware - it's handled separately
  for (const arg of node.arguments.slice(1, -1)) {
    // A middleware passed by reference: `app.get(path, signedIn, …)`.
    if (isIdentifier(arg)) {
      const declaration = referencedFunction(arg, typeChecker);
      if (declaration) {
        middlewareDeclarations.push(declaration);
      }
      continue;
    }
    if (isCall(arg)) {
      // A middleware factory: `app.get(path, authenticate(), …)`.
      if (isIdentifier(arg.expression)) {
        const declaration = referencedFunction(arg.expression, typeChecker);
        if (declaration) {
          middlewareDeclarations.push({ ...declaration, factory: true });
        }
      }

      // Also check if the call expression argument itself is an arrow function
      // e.g., middleware((ctx) => {...})
      if (arg === validate) {
        continue;
      }
      const firstArg = arg.arguments[0];
      if (isFunctionWithBody(firstArg)) {
        middlewareDeclarations.push({ node: firstArg });
      }
    }
  }

  const sourceFile = node.getSourceFile();
  const selectors = toSelectors(
    selector,
    selector.body.expression.properties,
    typeChecker,
    `${method.toUpperCase()} ${path}`,
    bindings,
  );

  typeDeriver.setTrace({
    file: sourceFile.fileName,
    operation: `${method.toUpperCase()} ${path}`,
  });

  const responses: ResponseItem[] = [];

  // Analyze all middlewares for potential responses
  for (const middleware of middlewareDeclarations) {
    const scope = responseScope(middleware.node);
    for (const token of returnTokens(middleware.node, typeChecker)) {
      // A factory's own throw runs while the app is built, not per request.
      if (
        middleware.factory &&
        token.kind === 'thrown' &&
        findAncestor(token.node.parent, isFunctionWithBody) === middleware.node
      ) {
        continue;
      }
      const items = responseAnalyzer(scope, token);
      if (middleware.name !== undefined) {
        for (const item of items) {
          item.middlewareName = middleware.name;
        }
      }
      responses.push(...items);
    }
  }

  // Analyze the main handler for responses
  const scope = responseScope(handler);
  for (const token of returnTokens(handler, typeChecker)) {
    responses.push(...responseAnalyzer(scope, token));
  }

  paths.addPath(
    operationName,
    path,
    method,
    contentType
      ? isStringLiteral(contentType)
        ? contentType.text
        : undefined
      : undefined,
    selectors,
    responses,
    {
      ...metadata,
      ...(security
        ? {
            security: middlewareSecurity(
              node.arguments.slice(1, -1),
              security,
              typeChecker,
            ),
          }
        : {}),
    },
  );

  function moveOn() {
    node.forEachChild((node) =>
      visit(
        node,
        responseAnalyzer,
        paths,
        typeChecker,
        typeDeriver,
        bindings,
        validators,
        honoMethods,
        security,
      ),
    );
  }
}

/**
 * The path a route call registers: its first argument, whose type must be one
 * string literal (a literal, or a const of one). Any other path fails, naming
 * the route, since the route serves requests the document would not name.
 */
function routePath(
  route: CallExpression,
  path: Expression,
  checker: Checker,
): string {
  const type = checker.getTypeAtLocation(path);
  if (!type.isStringLiteralType()) {
    throw new Error(
      `${route.expression.getText()} at ${nodeLocation(route)} registers the path ${path.getText()}, whose type is ${checker.typeToString(type)}, not one string literal, so the document cannot name the route. Write the path as a string literal, or a const whose type is one (\`as const\`).`,
    );
  }
  return type.value;
}

/** Whether `call` calls `@sdk-it/hono/runtime`'s validate, under any import name. */
function callsValidate(
  call: CallExpression,
  validators: ReadonlySet<TsSymbol>,
  checker: Checker,
): boolean {
  const callee = call.expression;
  if (!isIdentifier(callee) && !isPropertyAccessExpression(callee)) {
    return false;
  }
  const symbol = resolvedSymbol(callee, checker);
  return symbol !== undefined && validators.has(symbol);
}

/**
 * The symbols of `@sdk-it/hono/runtime`'s validate and its `openapi` alias, so
 * a route matches the function itself and not a name that reads like it.
 */
function validatorSymbols(exports: ModuleExports): ReadonlySet<TsSymbol> {
  const symbols = new Set<TsSymbol>();
  for (const name of ['validate', 'openapi']) {
    const symbol = exports.resolve({
      kind: 'export',
      module: '@sdk-it/hono/runtime',
      name,
    });
    if (symbol) {
      symbols.add(symbol);
    }
  }
  return symbols;
}

/** The analyzer's error readers, each class reader keyed by the class it declares as the program resolves it. */
function resolvedErrorReaders(
  readers: readonly ThrownErrorReader[],
  exports: ModuleExports,
): ErrorReaders {
  const classes = new Map<TsSymbol, ConstructedErrorReader>();
  const factories: FactoryErrorReader[] = [];
  for (const reader of readers) {
    if ('call' in reader) {
      factories.push(reader);
      continue;
    }
    const errorClass = exports.resolve(reader.declaration);
    if (errorClass && !classes.has(errorClass)) {
      classes.set(errorClass, reader);
    }
  }
  return { classes, factories };
}

/** The analyzer of each declaration `returns` names, keyed by the symbol it resolves to in the program. */
function declaredReturns(
  returns: readonly DeclaredReturn[],
  exports: ModuleExports,
  checker: Checker,
): ReadonlyMap<TsSymbol, ReturnedValueAnalyzer> {
  const analyzers = new Map<TsSymbol, ReturnedValueAnalyzer>();
  for (const { declaration, analyzer } of returns) {
    const symbol =
      declaration.kind === 'global'
        ? checker.resolveName(
            declaration.name,
            SymbolFlags.Value,
            undefined,
            false,
          )
        : exports.resolve(declaration);
    if (symbol !== undefined) {
      analyzers.set(symbol, analyzer);
    }
  }
  return analyzers;
}

/**
 * Each field of a validate() selector, a `{ select, against }` object:
 * `select: payload.body` reads the whole body, `select: payload.<source>.<name>`
 * one value. A field the analysis cannot document fails it, naming the field
 * and the fix, since the route validates the field at run time.
 */
function toSelectors(
  selector: ArrowFunction,
  fields: readonly ObjectLiteralElementLike[],
  typeChecker: Checker,
  operation: string,
  bindings: AgainstBindings,
): Selector[] {
  return fields.map((field) => {
    const fail = (input: string, reason: string): never => {
      throw new Error(
        `${operation} input ${input}: ${reason}\n  at ${nodeLocation(field)}`,
      );
    };
    if (!isPropertyAssignment(field)) {
      return fail(
        field.getText(),
        `the analysis reads only a field that is a property of the returned object. ${fieldFix}`,
      );
    }
    const input = field.name.getText();
    const parts = fieldParts(field.initializer);
    if (parts === undefined) {
      return fail(
        input,
        `${field.initializer.getText()} is not an object of exactly the two properties select and against. ${fieldFix}`,
      );
    }
    const { against } = parts;
    const validation = () => ({
      against: against.getText(),
      imports: bindings.of(against, typeChecker, { operation, input }),
    });
    const select = skipOuterExpressions(parts.select);
    const semanticSource = (source: string): SemanticSource =>
      isSemanticSource(source)
        ? source
        : fail(
            input,
            `payload has no source ${source}. Read params, query, queries, headers or body.`,
          );

    const whole = payloadSource(select, selector, typeChecker);
    if (whole !== undefined) {
      const source = semanticSource(whole);
      if (source === 'body') {
        return { kind: 'body', ...validation() };
      }
      return fail(
        input,
        `${select.getText()} selects the whole ${source} source, and only the body is selected whole. Select one of its values: payload.${source}.<name>.`,
      );
    }

    const named =
      isPropertyAccessExpression(select) || isElementAccessExpression(select)
        ? select
        : undefined;
    const origin =
      named && payloadSource(named.expression, selector, typeChecker);
    if (named === undefined || origin === undefined) {
      return fail(
        input,
        `${select.getText()} is not a value of the selector's parameter. Select payload.<source>.<name>, payload.<source>['<name>'] or payload.body, on the parameter or on a source destructured from it (({ query }) => …).`,
      );
    }
    const source = semanticSource(origin);
    if (isPropertyAccessExpression(named)) {
      return { kind: 'field', source, name: named.name.text, ...validation() };
    }
    const name = typeChecker.getTypeAtLocation(named.argumentExpression);
    if (!name.isStringLiteralType()) {
      return fail(
        input,
        `the name ${named.argumentExpression.getText()} has the type ${typeChecker.typeToString(name)}, not one string literal, so the document cannot name the value it reads. Write the name as a string literal, or a const whose type is one.`,
      );
    }
    return { kind: 'field', source, name: name.value, ...validation() };
  });
}

const fieldFix =
  'Write the field as `name: { select: payload.<source>.<name>, against: <schema> }`.';

/** The select and the schema of a field's value, when it is an object literal of exactly those two property assignments. */
function fieldParts(
  value: Expression,
): { select: Expression; against: Expression } | undefined {
  const object = skipOuterExpressions(value);
  if (!isObjectLiteralExpression(object) || object.properties.length !== 2) {
    return undefined;
  }
  const part = (name: 'select' | 'against') =>
    object.properties
      .filter(isPropertyAssignment)
      .find((property) => writtenName(property.name) === name)?.initializer;
  const select = part('select');
  const against = part('against');
  return select && against && { select, against };
}

/** The name that an identifier or a string literal writes. */
function writtenName(name: Node): string | undefined {
  return isIdentifier(name) || isStringLiteral(name) ? name.text : undefined;
}

/**
 * The source of the payload that an expression reads: `<payload>.<source>` on
 * the selector's parameter, or `<source>` destructured from it
 * (`({ query }) => …`).
 */
function payloadSource(
  expression: Expression,
  selector: ArrowFunction,
  checker: Checker,
): string | undefined {
  const [payload] = selector.parameters;
  if (payload === undefined) {
    return undefined;
  }
  const read = skipOuterExpressions(expression);
  const named = isPropertyAccessExpression(read)
    ? skipOuterExpressions(read.expression)
    : read;
  if (!isIdentifier(named)) {
    return undefined;
  }
  const declaration = checker
    .getSymbolAtLocation(named)
    ?.valueDeclaration?.resolve();
  if (isPropertyAccessExpression(read)) {
    return declaration === payload ? read.name.text : undefined;
  }
  if (
    declaration === undefined ||
    !isBindingElement(declaration) ||
    declaration.dotDotDotToken !== undefined ||
    declaration.parent.parent !== payload
  ) {
    return undefined;
  }
  const key = declaration.propertyName ?? declaration.name;
  return key && writtenName(key);
}

/** The handlers the program registers on its Hono app, beside its routes. */
class AppHandlers {
  readonly #program: AnalysisProject['program'];
  readonly #checker: Checker;
  readonly #honoMethods: ReadonlySet<TsSymbol>;

  constructor(
    { program, checker }: AnalysisProject,
    honoMethods: ReadonlySet<TsSymbol>,
  ) {
    this.#program = program;
    this.#checker = checker;
    this.#honoMethods = honoMethods;
  }

  /**
   * What the app's not-found handler (`app.notFound(handler)`) sends, read like
   * a route handler; undefined when the program registers none. A route that
   * returns `c.notFound()` sends it (Hono's Context.notFound calls the handler).
   */
  notFoundResponses(respond: Respond): ResponseItem[] | undefined {
    const handlers = this.#registered('notFound');
    if (handlers.length === 0) {
      return undefined;
    }
    return handlers.flatMap((handler) => {
      const scope = responseScope(handler);
      // What the app sends for an error the not-found handler throws is not read yet.
      return returnTokens(handler, this.#checker).flatMap((token) =>
        token.kind === 'returned' ? respond(scope, token.node) : [],
      );
    });
  }

  /**
   * The app's error handler (`app.onError(handler)`), when the program
   * registers one: an inline function, or a reference to a function's
   * declaration. A handler that resolves to no function with a body fails,
   * naming the call. A sub-app's handler cannot be told apart from the app's
   * yet, so a program that registers more than one fails, naming each.
   */
  errorHandler(): ErrorHandler | undefined {
    const handlers = this.#registered('onError');
    if (handlers.length > 1) {
      throw new Error(
        `analyze reads one app.onError, and the program registers ${handlers.length}: ${handlers.map((handler) => nodeLocation(handler)).join(', ')}. A sub-app's onError is not read yet.`,
      );
    }
    const [handler] = handlers;
    return (
      handler &&
      new ErrorHandler(handler, this.#checker, (node, value) =>
        returnTokens(node, this.#checker, value),
      )
    );
  }

  #registered(method: 'notFound' | 'onError'): FunctionWithBody[] {
    const handlers: FunctionWithBody[] = [];
    const find = (node: Node): void => {
      if (isCall(node) && isPropertyAccessExpression(node.expression)) {
        const [handler, ...others] = node.arguments;
        if (
          node.expression.name.text === method &&
          handler !== undefined &&
          others.length === 0 &&
          callsHonoMethod(node, this.#honoMethods, this.#checker)
        ) {
          handlers.push(registeredHandler(node, handler, this.#checker));
        }
      }
      node.forEachChild(find);
    };
    for (const sourceFile of sourceFiles(this.#program)) {
      find(sourceFile);
    }
    return handlers;
  }
}

/** A route handler or middleware, whose first parameter is its Hono context. */
function responseScope(handler: FunctionWithBody): ResponseScope {
  const [context] = handler.parameters;
  return { handler, context };
}

/** Whether `node`, a value the scope's handler returns, is `c.notFound()` on the handler's own context. */
function returnsNotFound({ context }: ResponseScope, node: Node): boolean {
  return (
    context !== undefined &&
    isCall(node) &&
    node.arguments.length === 0 &&
    isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'notFound' &&
    isIdentifier(node.expression.expression) &&
    node.expression.expression.text === context.name.getText()
  );
}

/**
 * Whether `call` calls a method of Hono's HonoBase, such as
 * `app.onError`, and not a method of that name on another object.
 */
function callsHonoMethod(
  call: CallExpression,
  honoMethods: ReadonlySet<TsSymbol>,
  checker: Checker,
): boolean {
  if (!isPropertyAccessExpression(call.expression)) {
    return false;
  }
  const method = checker.getSymbolAtLocation(call.expression.name);
  return (
    method !== undefined &&
    checker.getRootSymbols(method).some((root) => honoMethods.has(root))
  );
}

/**
 * The declared members of `hono/hono-base`'s HonoBase (route methods,
 * `onError`, `notFound`), which every Hono class extends: `hono`'s, the
 * presets' (`hono/tiny`, `hono/quick`) and a package's subclass (such as
 * `@hono/zod-openapi`'s OpenAPIHono). A member of an app, of a subclass or of
 * `basePath()`'s result has one of them as its root symbol.
 */
function honoMethodSymbols(
  exports: ModuleExports,
  checker: Checker,
): ReadonlySet<TsSymbol> {
  const honoBase = exports.resolve({
    kind: 'export',
    module: 'hono/hono-base',
    name: 'HonoBase',
  });
  return new Set(
    honoBase
      ? checker
          .getPropertiesOfType(checker.getDeclaredTypeOfSymbol(honoBase))
          .flatMap((member) => checker.getRootSymbols(member))
      : [],
  );
}

/**
 * The function a registration (`app.onError(handler)`, `app.notFound(handler)`,
 * a route's handler) passes: inline, or by reference. One that resolves to no
 * function with a body fails, naming the call.
 */
function registeredHandler(
  call: CallExpression,
  argument: Expression,
  checker: Checker,
): FunctionWithBody {
  const handler =
    isIdentifier(argument) || isPropertyAccessExpression(argument)
      ? referencedFunction(argument, checker)?.node
      : argument;
  if (!isFunctionWithBody(handler)) {
    throw new Error(
      `${call.expression.getText()} at ${nodeLocation(call)} registers ${argument.getText()}, which analyze cannot resolve to a function with a body, so the responses it sends cannot be documented. Register an inline function, or a function declaration, a variable or an object property initialized with a function, that the program reads as source.`,
    );
  }
  return handler;
}

/** A function with a body and the name of the symbol that declares it. */
interface DeclaredFunction {
  name: string;
  node: FunctionWithBody;
}

/**
 * The function a reference names, through import aliases and value aliases
 * (`const openapi = validate`, `{ handleError }`): a function or method
 * declaration, or a variable or object property initialized with a function
 * (`{ handleError: (error, c) => … }`). Its name is the declaring symbol's, so
 * a local alias never renames what the document derives from it.
 */
function referencedFunction(
  reference: Identifier | PropertyAccessExpression,
  checker: Checker,
): DeclaredFunction | undefined {
  return declaredFunction(
    resolvedSymbol(reference, checker),
    checker,
    new Set(),
  );
}

function declaredFunction(
  symbol: TsSymbol | undefined,
  checker: Checker,
  followed: Set<TsSymbol>,
): DeclaredFunction | undefined {
  // A value alias that reaches itself (`const a = b, b = a`) names no function.
  if (symbol === undefined || followed.has(symbol)) {
    return undefined;
  }
  followed.add(symbol);
  const declarations = [symbol.valueDeclaration, ...symbol.declarations]
    .map((handle) => handle?.resolve())
    .filter((declaration) => declaration !== undefined);
  const declared = declarations.find(isFunctionWithBody);
  if (declared) {
    return { name: symbol.name, node: declared };
  }
  for (const declaration of declarations) {
    if (
      isVariableDeclaration(declaration) ||
      isPropertyAssignment(declaration)
    ) {
      const { initializer } = declaration;
      if (isFunctionWithBody(initializer)) {
        return { name: symbol.name, node: initializer };
      }
      if (
        initializer &&
        (isIdentifier(initializer) || isPropertyAccessExpression(initializer))
      ) {
        const aliased = declaredFunction(
          resolvedSymbol(initializer, checker),
          checker,
          followed,
        );
        if (aliased) {
          return aliased;
        }
      }
    }
    if (isShorthandPropertyAssignment(declaration)) {
      const value = declaredFunction(
        checker.getShorthandAssignmentValueSymbol(declaration),
        checker,
        followed,
      );
      if (value) {
        return value;
      }
    }
  }
  return undefined;
}

export interface AnalyzeOptions {
  /**
   * The exports an `against` may read through a named import of its route
   * file, such as Prisma's `$Enums` and `Prisma`. Any other named import is
   * refused.
   */
  allowedNamedImports?: readonly string[];
  /** A TypeScript type name and the JSON Schema written in its place, added onto the defaults. */
  types?: Readonly<Record<string, SchemaObject>>;
  responseAnalyzer: ResponseAnalyzer;
  middlewareSecurity?: readonly MiddlewareSecurityRule[];
}

/** Every option analyze() takes; TypeScript keeps it equal to AnalyzeOptions. */
const analyzeOptions: Record<keyof AnalyzeOptions, true> = {
  allowedNamedImports: true,
  types: true,
  responseAnalyzer: true,
  middlewareSecurity: true,
};

export async function analyze(
  project: AnalysisProject,
  config: AnalyzeOptions,
): Promise<{
  paths: PathsObject;
  tags: string[];
  components: OpenAPIComponentsObject;
}> {
  // A JavaScript caller has no type check, so an option analyze() does not
  // take (one it took before, such as typesMap) would silently change the document.
  for (const option of Object.keys(config)) {
    if (!Object.hasOwn(analyzeOptions, option)) {
      throw new TypeError(
        `analyze() takes no option '${option}'. It takes ${Object.keys(analyzeOptions).join(', ')}.`,
      );
    }
  }
  const typeChecker = project.checker;
  const exports = new ModuleExports(project);
  const typeDeriver = new TypeDeriver(typeChecker, exports, config.types);
  using evaluator = new ZodEvaluator({
    conditions: project.program.getCompilerOptions().customConditions ?? [],
  });
  const paths = new Paths({ evaluator });
  const bindings = new AgainstBindings(config.allowedNamedImports ?? []);
  const security: SecurityAnalysis | undefined = config.middlewareSecurity && {
    rules: config.middlewareSecurity,
    matched: new Set(),
  };

  const analyzer = config.responseAnalyzer;
  const declared = declaredReturns(analyzer.returns, exports, typeChecker);
  const respond: Respond = (scope, returned) => {
    const callee = referencedSymbol(returned.expression, typeChecker);
    // A callee no declaration names, such as c.json, is the default analyzer's.
    const read = (callee && declared.get(callee)) ?? analyzer.default;
    return read(scope, typeDeriver, returned);
  };
  const honoMethods = honoMethodSymbols(exports, typeChecker);
  const appHandlers = new AppHandlers(project, honoMethods);
  const notFound = appHandlers.notFoundResponses(respond);
  const dispatch: Respond = (scope, returned) =>
    notFound && returnsNotFound(scope, returned)
      ? notFound.map((item) => ({ ...item }))
      : respond(scope, returned);
  const errorHandler = appHandlers.errorHandler();
  const validators = validatorSymbols(exports);
  const errorReaders = resolvedErrorReaders(analyzer.errors, exports);

  for (const sourceFile of sourceFiles(project.program)) {
    logger(`Visiting ${sourceFile.fileName}`);
    try {
      visit(
        sourceFile,
        (scope, token) => {
          if (token.kind === 'returned') {
            return dispatch(scope, token.node);
          }
          const site = throwSite(token.node, typeChecker, errorReaders);
          return errorHandler
            ? errorHandler.responsesFor(site, dispatch)
            : analyzer.unhandled.responsesFor(site, typeDeriver);
        },
        paths,
        typeChecker,
        typeDeriver,
        bindings,
        validators,
        honoMethods,
        security,
      );
    } catch (error) {
      if (!(error instanceof UnresolvedTypeError)) {
        throw error;
      }
      // A binding that does not load, such as a client that is not generated,
      // is the cause a response type that does not resolve often shares.
      await bindings.load(evaluator, project.program);
      throw new Error(
        `${error.message}. TypeScript reports:\n${formatDiagnostics(unresolvedReferences(project.program), project.program)}`,
        { cause: error },
      );
    }
  }

  for (const rule of security?.rules ?? []) {
    if (!security?.matched.has(rule)) {
      console.warn(
        `⚠ Security middleware ${rule.middleware.import} from ${rule.middleware.from} matched no route\n  routes it protects are documented as public`,
      );
    }
  }

  await bindings.load(evaluator, project.program);
  const pathsObject = await paths.getPaths();
  const components: OpenAPIComponentsObject = {
    schemas: {
      ...paths.getSharedSchemas(),
      ...Object.entries(typeDeriver.collector).reduce(
        (acc, [key, value]) => ({ ...acc, [key]: toSchema(value) }),
        {},
      ),
    },
  };

  return {
    paths: pathsObject,
    tags: paths.getTags(),
    components,
  };
}

/** TypeScript's diagnostics for a module, export or name that does not resolve. */
const unresolvedReferenceCodes = new Set([
  2304, // Cannot find name
  2305, // Module has no exported member
  2307, // Cannot find module
  2503, // Cannot find namespace
  2552, // Cannot find name, did you mean
  2614, // Module has no exported member, did you mean a default import
  2694, // Namespace has no exported member
  2724, // Module has no exported member, did you mean
  2792, // Cannot find module, did you mean to set moduleResolution
]);

function unresolvedReferences(program: AnalysisProgram) {
  return program
    .getSemanticDiagnostics()
    .filter((diagnostic) => unresolvedReferenceCodes.has(diagnostic.code));
}

export type Serialized = ReturnType<typeof analyze>;

function isFunctionWithBody(node: Node | undefined): node is FunctionWithBody {
  if (!node) {
    return false;
  }
  return (
    (isFunctionDeclaration(node) ||
      isFunctionExpression(node) ||
      isArrowFunction(node) ||
      isMethodDeclaration(node) ||
      isConstructorDeclaration(node) ||
      isGetAccessorDeclaration(node) ||
      isSetAccessorDeclaration(node)) &&
    !!node.body
  );
}
