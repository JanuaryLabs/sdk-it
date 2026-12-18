import type {
  CallExpression,
  Expression,
  NewExpression,
  Node,
  ObjectLiteralExpression,
  PropertyName,
} from '@typescript/native/ast';
import {
  isArrowFunction,
  isBlock,
  isCallExpression,
  isComputedPropertyName,
  isExpression,
  isFunctionExpression,
  isIdentifier,
  isNewExpression,
  isNullLiteral,
  isNumericLiteral,
  isObjectLiteralExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isReturnStatement,
  isShorthandPropertyAssignment,
  isStringLiteral,
  isVariableDeclaration,
} from '@typescript/native/ast/is';
import { type Checker, SymbolFlags } from '@typescript/native/sync';

import {
  $types,
  ResponseAnalyzer,
  type ResponseItem,
  type ResponseScope,
  type ReturnedValueAnalyzer,
} from '@sdk-it/core';
import { type TypeDeriver, referencedSymbol } from '@sdk-it/core/deriver.js';
import {
  isOuterExpression,
  skipOuterExpressions,
} from '@sdk-it/core/outer-expressions.js';
import type { ThrownBinding } from '@sdk-it/core/thrown.js';

import { getConstantValue } from './constant-value.js';
import { EvlogErrorMembers } from './evlog.js';
import { HonoDefaultErrorHandler } from './hono-default-error-handler.js';
import { HTTPExceptionMembers } from './http-exception-members.js';
import { StatusResolver } from './status-resolver.js';

function resolveStatusCode(node: Node) {
  if (isNumericLiteral(node)) {
    return node.text;
  }
  throw new Error(`Could not resolve status code`);
}

/** The status `node` gives: in an error handler, the one the bound throw site gives. */
function statusOf(
  { handler }: ResponseScope,
  deriver: TypeDeriver,
  node: Expression,
  binding: ThrownBinding | undefined,
) {
  return binding
    ? new StatusResolver(deriver.checker, handler, binding).resolve(node)
    : resolveStatusCode(node);
}

/** One binding per value the members read in the body and the status can hold, or none outside an error handler. */
function variantsOf(
  binding: ThrownBinding | undefined,
  body: Expression | undefined,
  status: Expression | undefined,
) {
  return binding ? binding.distribute(body, status) : [binding];
}

function normalizeContentType(value: string | undefined) {
  if (!value) {
    return undefined;
  }
  return value.split(';')[0]?.trim();
}

function getPropertyNameText(
  name: PropertyName,
  checker: Checker,
): string | undefined {
  if (isIdentifier(name) || isStringLiteral(name) || isNumericLiteral(name)) {
    return name.text;
  }
  if (isComputedPropertyName(name)) {
    const expression = name.expression;
    if (isStringLiteral(expression) || isNumericLiteral(expression)) {
      return expression.text;
    }
    const value = getConstantValue(checker, expression);
    if (typeof value === 'string' || typeof value === 'number') {
      return String(value);
    }
  }
  return undefined;
}

function resolveHeadersObject(
  headersNode: Node | undefined,
  checker: Checker,
): ObjectLiteralExpression | undefined {
  if (!headersNode) {
    return undefined;
  }
  const unwrapObjectLiteral = (
    expression: Expression,
  ): ObjectLiteralExpression | undefined => {
    const value = skipOuterExpressions(expression);
    return isObjectLiteralExpression(value) ? value : undefined;
  };
  if (isObjectLiteralExpression(headersNode)) {
    return headersNode;
  }
  if (isOuterExpression(headersNode)) {
    return resolveHeadersObject(headersNode.expression, checker);
  }
  if (
    isNewExpression(headersNode) &&
    referencedSymbol(headersNode.expression, checker) ===
      checker.resolveName('Headers', SymbolFlags.Value, undefined, false)
  ) {
    const [init] = headersNode.arguments ?? [];
    return init ? resolveHeadersObject(init, checker) : undefined;
  }
  if (isCallExpression(headersNode)) {
    const callee = skipOuterExpressions(headersNode.expression);
    if (isArrowFunction(callee) || isFunctionExpression(callee)) {
      if (isExpression(callee.body)) {
        const bodyLiteral = unwrapObjectLiteral(callee.body);
        if (bodyLiteral) {
          return bodyLiteral;
        }
      }
      if (isBlock(callee.body)) {
        for (const statement of callee.body.statements) {
          const returned =
            isReturnStatement(statement) && statement.expression
              ? unwrapObjectLiteral(statement.expression)
              : undefined;
          if (returned) {
            return returned;
          }
        }
      }
    }
  }
  if (isShorthandPropertyAssignment(headersNode)) {
    const symbol = checker.getShorthandAssignmentValueSymbol(headersNode);
    const decl = (
      symbol?.valueDeclaration ?? symbol?.declarations[0]
    )?.resolve();
    if (decl && isVariableDeclaration(decl) && decl.initializer) {
      return resolveHeadersObject(decl.initializer, checker);
    }
  }
  if (isIdentifier(headersNode)) {
    const symbol = checker.getSymbolAtLocation(headersNode);
    const decl = (
      symbol?.valueDeclaration ?? symbol?.declarations[0]
    )?.resolve();
    if (decl && isVariableDeclaration(decl) && decl.initializer) {
      return resolveHeadersObject(decl.initializer, checker);
    }
  }
  return undefined;
}

function getHeaderValue(
  headersNode: Node | undefined,
  headerName: string,
  checker: Checker,
) {
  const headersObject = resolveHeadersObject(headersNode, checker);
  if (!headersObject) {
    return undefined;
  }
  for (const prop of headersObject.properties) {
    if (!isPropertyAssignment(prop)) {
      continue;
    }
    const key = getPropertyNameText(prop.name, checker);
    if (!key || key.toLowerCase() !== headerName.toLowerCase()) {
      continue;
    }
    const value = getConstantValue(checker, prop.initializer);
    return typeof value === 'string' ? value : undefined;
  }
  return undefined;
}

function isJsonContentType(contentType: string) {
  return contentType.endsWith('/json') || contentType.endsWith('+json');
}

function isTextContentTypeValue(contentType: string) {
  return contentType.startsWith('text/');
}

function inferContentType(
  body: Node | undefined,
  headers: Node | undefined,
  defaultContentType: string,
  checker: Checker,
) {
  if (!body) {
    return 'empty';
  }
  const headerContentType = normalizeContentType(
    getHeaderValue(headers, 'Content-Type', checker),
  );
  if (headerContentType) {
    return headerContentType;
  }
  return defaultContentType;
}

function getHeaderKeys(headersNode: Node | undefined, checker: Checker) {
  if (!headersNode) {
    return [];
  }
  const type = checker.getTypeAtLocation(
    resolveHeadersObject(headersNode, checker) ?? headersNode,
  );
  return checker.getPropertiesOfType(type).map((prop) => prop.name);
}

/** The response a returned `new Response(body, init)` of the Fetch API's Response sends. */
export const newResponse: ReturnedValueAnalyzer = (scope, deriver, node) => {
  if (!isNewExpression(node)) {
    return [];
  }
  const [argument, init] = node.arguments ?? [];
  // A body of null sends nothing, as for c.body(null) in defaultResponseAnalyzer.
  const body = argument && isNullLiteral(argument) ? undefined : argument;
  let statusNode: Expression | undefined;
  let headersNode: Node | undefined;
  if (init && isObjectLiteralExpression(init)) {
    for (const prop of init.properties) {
      if (!isPropertyAssignment(prop)) {
        if (isShorthandPropertyAssignment(prop)) {
          const key = prop.name.getText();
          if (key === 'headers') {
            headersNode = prop;
          }
        }
        continue;
      }
      const key = getPropertyNameText(prop.name, deriver.checker);
      if (!key) {
        continue;
      }
      if (key === 'status') {
        statusNode = prop.initializer;
      } else if (key === 'headers') {
        headersNode = prop.initializer;
      }
    }
  }

  const contentType = inferContentType(
    body,
    headersNode,
    'application/octet-stream',
    deriver.checker,
  );

  const normalized = contentType.toLowerCase();
  const shouldSerialize =
    !!body &&
    (isJsonContentType(normalized) || isTextContentTypeValue(normalized));

  return variantsOf(scope.binding, body, statusNode).map((binding) => ({
    headers: getHeaderKeys(headersNode, deriver.checker),
    contentType,
    statusCode: statusNode
      ? statusOf(scope, deriver, statusNode, binding)
      : '200',
    response: shouldSerialize
      ? deriver.serializeNode(body, binding)
      : undefined,
  }));
};

/** The context methods that send their first argument as the raw body. */
const rawBodyMethods = new Set(['body', 'newResponse']);

/** The media type each Hono context method sends when no Content-Type header is passed (hono/dist/context.js). */
const defaultMediaTypes = new Map([
  ['json', 'application/json'],
  ['text', 'text/plain'],
  ['html', 'text/html'],
]);

/** The response `returned`, a value the handler returns, sends when it is a call on the handler's context, such as `c.json(body, 201)`. */
export function defaultResponseAnalyzer(
  scope: ResponseScope,
  deriver: TypeDeriver,
  returned: CallExpression | NewExpression,
): ResponseItem[] {
  const { context } = scope;
  if (
    !context ||
    !isCallExpression(returned) ||
    !isPropertyAccessExpression(returned.expression)
  ) {
    return [];
  }
  const method = returned.expression;
  if (
    !isIdentifier(method.expression) ||
    method.expression.text !== context.name.getText()
  ) {
    return [];
  }
  const [argument, statusCode, headers] = returned.arguments;
  if (method.name.text === 'notFound' && returned.arguments.length === 0) {
    // An app with no app.notFound handler answers c.notFound() with Hono's own:
    // c.text('404 Not Found', 404) (hono/dist/hono-base.js notFoundHandler).
    return [
      {
        headers: [],
        contentType: 'text/plain',
        statusCode: '404',
        schema: { type: 'string' },
      },
    ];
  }
  if (method.name.text === 'redirect') {
    // Hono's c.redirect(location, status = 302) sets Location and sends no body.
    return [
      {
        headers: ['Location'],
        contentType: 'empty',
        statusCode: statusCode
          ? statusOf(scope, deriver, statusCode, scope.binding)
          : '302',
      },
    ];
  }
  const rawBody = rawBodyMethods.has(method.name.text);
  // A raw body of null sends nothing; c.json(null) still sends the JSON text null.
  // newResponse repeats this rule for new Response(null).
  const body =
    rawBody && argument && isNullLiteral(argument) ? undefined : argument;
  let sentAs = defaultMediaTypes.get(method.name.text) ?? 'application/json';
  if (!body) {
    sentAs = 'empty';
  } else if (rawBody) {
    sentAs = 'application/octet-stream';
  }
  return variantsOf(scope.binding, body, statusCode).map((binding) => ({
    headers: getHeaderKeys(headers, deriver.checker),
    contentType: inferContentType(body, headers, sentAs, deriver.checker),
    statusCode: statusCode
      ? statusOf(scope, deriver, statusCode, binding)
      : '200',
    response: body ? deriver.serializeNode(body, binding) : undefined,
  }));
}

export function streamText(
  _scope: ResponseScope,
  _deriver: TypeDeriver,
): ResponseItem[] {
  return [
    {
      contentType: 'text/plain',
      headers: [{ 'Transfer-Encoding': ['chunked'] }],
      statusCode: '200',
      response: {
        optional: false,
        kind: 'primitive',
        [$types]: ['string'],
      },
    },
  ];
}

export function stream(
  _scope: ResponseScope,
  _deriver: TypeDeriver,
): ResponseItem[] {
  return [
    {
      contentType: 'application/octet-stream',
      headers: [],
      statusCode: '200',
      response: {
        optional: false,
        kind: 'primitive',
        [$types]: ['string'],
      },
    },
  ];
}

export function streamSSE(
  _scope: ResponseScope,
  _deriver: TypeDeriver,
): ResponseItem[] {
  return [
    {
      contentType: 'text/event-stream',
      headers: [],
      statusCode: '200',
      response: {
        optional: false,
        kind: 'primitive',
        [$types]: ['string'],
      },
    },
  ];
}

export const responseAnalyzer: ResponseAnalyzer = new ResponseAnalyzer({
  returns: [
    {
      declaration: { kind: 'global', name: 'Response' },
      analyzer: newResponse,
    },
    {
      declaration: {
        kind: 'export',
        module: 'hono/streaming',
        name: 'streamText',
      },
      analyzer: streamText,
    },
    {
      declaration: { kind: 'export', module: 'hono/streaming', name: 'stream' },
      analyzer: stream,
    },
    {
      declaration: {
        kind: 'export',
        module: 'hono/streaming',
        name: 'streamSSE',
      },
      analyzer: streamSSE,
    },
  ],
  default: defaultResponseAnalyzer,
  errors: [new HTTPExceptionMembers(), new EvlogErrorMembers()],
  unhandled: new HonoDefaultErrorHandler(),
});

export default responseAnalyzer;
