import type { Context, TypedResponse } from 'hono';
import { getContext } from 'hono/context-storage';
import type {
  ContentfulStatusCode,
  RedirectStatusCode,
} from 'hono/utils/http-status';

/**
 * The body of a string is the raw string, or its JSON text with quotes, so its
 * literal type would be false. The type of any other value does not tell what
 * arrives: an Error is sent as `{}`, a Date as a string, and an instance of a
 * class without its getters.
 */
type SentBody<Value> = Value extends null | undefined
  ? null
  : Value extends string
    ? string
    : unknown;

type BodyResponse<Value = unknown> = Response &
  TypedResponse<SentBody<Value>, ContentfulStatusCode, 'body'>;

/**
 * Response takes any object: it sends one of these as its bytes, as it does a
 * form or a Node.js stream, and one it does not know as its text. So no object
 * is refused.
 */
function isObjectBody(
  value: unknown,
): value is ArrayBuffer | Blob | ReadableStream | Uint8Array<ArrayBuffer> {
  return typeof value === 'object' && value !== null;
}

function rawBody(value: unknown) {
  return isObjectBody(value) ? value : String(value);
}

function send<Value>(
  context: Context,
  value: Value,
  status: ContentfulStatusCode,
  headers?: Readonly<Record<string, string>>,
): BodyResponse<Value>;
function send(
  context: Context,
  value: unknown,
  status: ContentfulStatusCode,
  headers?: Readonly<Record<string, string>>,
): BodyResponse {
  if (value === undefined || value === null) {
    return context.body(null, status, headers);
  }
  const responseHeaders = { ...headers };
  responseHeaders['Content-Type'] ??= 'application/json';
  if (responseHeaders['Content-Type'].includes('application/json')) {
    return context.body(JSON.stringify(value), status, responseHeaders);
  }
  return context.body(rawBody(value), status, responseHeaders);
}

function sendCreated<ValueOrUri, Value>(
  context: Context,
  valueOrUri: ValueOrUri,
  value: Value,
  headers?: Readonly<Record<string, string>>,
): BodyResponse<ValueOrUri extends string ? Value : ValueOrUri>;
function sendCreated(
  context: Context,
  valueOrUri: unknown,
  value: unknown,
  headers?: Readonly<Record<string, string>>,
): BodyResponse {
  if (typeof valueOrUri === 'string') {
    return send(context, value, 201, { Location: valueOrUri, ...headers });
  }
  return send(context, valueOrUri, 201, headers);
}

export function createOutput(contextFn: () => Context) {
  return {
    nocontent(): Response & TypedResponse<null, 204, 'body'> {
      const context = contextFn();
      return context.body(null, 204, {});
    },
    ok<Value>(
      value: Value,
      headers?: Record<string, string>,
    ): BodyResponse<Value> {
      return send(contextFn(), value, 200, headers);
    },
    created<ValueOrUri, Value>(
      valueOrUri: ValueOrUri,
      value: Value,
      headers?: Record<string, string>,
    ): BodyResponse<ValueOrUri extends string ? Value : ValueOrUri> {
      return sendCreated(contextFn(), valueOrUri, value, headers);
    },
    redirect(
      uri: string | URL,
      statusCode?: RedirectStatusCode,
    ): Response & TypedResponse<undefined, RedirectStatusCode, 'redirect'> {
      const context = contextFn();
      return context.redirect(uri.toString(), statusCode);
    },
    attachment(
      buffer: Uint8Array<ArrayBuffer>,
      filename: string,
      mimeType: string,
    ): Response & TypedResponse<Uint8Array<ArrayBuffer>, 200, 'body'> {
      const context = contextFn();
      return context.body(buffer, 200, {
        'Content-Type': mimeType,
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': buffer.length.toString(),
      });
    },
    badRequest<Value>(
      value: Value,
      headers?: Record<string, string>,
    ): BodyResponse<Value> {
      return send(contextFn(), value, 400, headers);
    },
    unauthorized<Value>(
      value: Value,
      headers?: Record<string, string>,
    ): BodyResponse<Value> {
      return send(contextFn(), value, 401, headers);
    },
    forbidden<Value>(
      value: Value,
      headers?: Record<string, string>,
    ): BodyResponse<Value> {
      return send(contextFn(), value, 403, headers);
    },
    notFound<Value>(
      value: Value,
      headers?: Record<string, string>,
    ): BodyResponse<Value> {
      return send(contextFn(), value, 404, headers);
    },
    notImplemented<Value>(
      value: Value,
      headers?: Record<string, string>,
    ): BodyResponse<Value> {
      return send(contextFn(), value, 501, headers);
    },
    accepted<Value>(
      value: Value,
      headers?: Record<string, string>,
    ): BodyResponse<Value> {
      return send(contextFn(), value, 202, headers);
    },
    conflict<Value>(
      value: Value,
      headers?: Record<string, string>,
    ): BodyResponse<Value> {
      return send(contextFn(), value, 409, headers);
    },
    unprocessableEntity<Value>(
      value: Value,
      headers?: Record<string, string>,
    ): BodyResponse<Value> {
      return send(contextFn(), value, 422, headers);
    },
    internalServerError<Value>(
      value: Value,
      headers?: Record<string, string>,
    ): BodyResponse<Value> {
      return send(contextFn(), value, 500, headers);
    },
    serviceUnavailable<Value>(
      value: Value,
      headers?: Record<string, string>,
    ): BodyResponse<Value> {
      return send(contextFn(), value, 503, headers);
    },
  };
}

export const output: ReturnType<typeof createOutput> = createOutput(() =>
  getContext(),
);
