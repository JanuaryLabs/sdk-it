import type {
  CallExpression,
  Expression,
  NewExpression,
  Node,
} from '@typescript/native/ast';
import {
  isCallExpression,
  isIdentifier,
  isNewExpression,
  isNullLiteral,
  isNumericLiteral,
  isPropertyAccessExpression,
} from '@typescript/native/ast/is';

import {
  $types,
  ResponseAnalyzer,
  type ResponseItem,
  type ResponseScope,
  type ReturnedValueAnalyzer,
} from '@sdk-it/core';
import type { TypeDeriver } from '@sdk-it/core/deriver.js';
import type { ThrownBinding } from '@sdk-it/core/thrown.js';

import { EvlogErrorMembers } from './evlog.ts';
import {
  FetchResponse,
  getHeaderKeys,
  inferContentType,
} from './fetch-response.ts';
import { HonoDefaultErrorHandler } from './hono-default-error-handler.ts';
import { HTTPExceptionMembers } from './http-exception-members.ts';
import { StatusResolver } from './status-resolver.ts';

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

/** The response a returned `new Response(body, init)` of the Fetch API's Response sends. */
export const newResponse: ReturnedValueAnalyzer = (scope, deriver, node) => {
  if (!isNewExpression(node)) {
    return [];
  }
  const sent = new FetchResponse(node, deriver.checker);
  return variantsOf(scope.binding, sent.body, sent.status).map((binding) =>
    sent.sentAt(
      sent.status ? statusOf(scope, deriver, sent.status, binding) : '200',
      deriver,
      binding,
    ),
  );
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
  // FetchResponse repeats this rule for new Response(null).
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
