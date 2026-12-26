import { safeParse } from 'fast-content-type-parse';
import type { MiddlewareHandler } from 'hono';
import { defineMiddleware } from 'hono/handler';
import { HTTPException } from 'hono/http-exception';
import z from 'zod';

type ContentType =
  | 'application/json'
  | 'application/x-www-form-urlencoded'
  | 'multipart/form-data'
  | 'text/plain';

/** A request source that holds named values; the body is also read whole. */
type FieldSource = 'body' | 'query' | 'queries' | 'params' | 'headers';

/** Where a field's value comes from: the whole body, or one named value of a source. */
type Selection =
  { kind: 'body' } | { kind: 'field'; source: FieldSource; name: string };

const selection: unique symbol = Symbol('selection');

/**
 * What a `payload` method returns: its schema's parse contract and the request
 * value it reads, with none of zod's methods. A zod method returns a new schema
 * that reads no request value, so a refinement or a chained call goes inside
 * the schema argument.
 */
type Selected<S extends z.ZodType> = Pick<S, '_zod' | '~standard'> & {
  readonly [selection]: Selection;
};

/** Reads the value `name` of one request source and parses it with `against`. */
type Field = <S extends z.ZodType>(name: string, against: S) => Selected<S>;

/** The request sources a selector reads, one method per source. */
interface Payload {
  /** Parses the whole body (`body(against)`) or one of its fields (`body(name, against)`). */
  body: {
    <S extends z.ZodType>(against: S): Selected<S>;
    <S extends z.ZodType>(name: string, against: S): Selected<S>;
  };
  query: Field;
  queries: Field;
  params: Field;
  headers: Field;
}

type Fields = Record<string, Selected<z.ZodType>>;
type Selector<T extends Fields> = (payload: Payload) => T;
type ValidateMiddleware<T extends Fields> = MiddlewareHandler<{
  Variables: { input: z.output<z.ZodObject<T>> };
}>;

/** A fresh copy of `against` per call, so one schema can serve two fields. */
function select<S extends z.ZodType>(against: S, read: Selection): Selected<S> {
  return Object.assign(against.clone(), { [selection]: read });
}

function field(source: FieldSource): Field {
  return (name, against) => select(against, { kind: 'field', source, name });
}

const payload: Payload = {
  body: <S extends z.ZodType>(
    ...args: [against: S] | [name: string, against: S]
  ) =>
    args.length === 1
      ? select(args[0], { kind: 'body' })
      : select(args[1], { kind: 'field', source: 'body', name: args[0] }),
  query: field('query'),
  queries: field('queries'),
  params: field('params'),
  headers: field('headers'),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validate selected request values and expose Zod's parsed output as `c.var.input`. */
export function validate<T extends Fields>(
  selector: Selector<T>,
): ValidateMiddleware<T>;
/** Enforce a content type before validating the selected request values. */
export function validate<T extends Fields>(
  expectedContentType: ContentType,
  selector: Selector<T>,
): ValidateMiddleware<T>;
export function validate<T extends Fields>(
  ...args: [selector: Selector<T>] | [ContentType, Selector<T>]
): ValidateMiddleware<T> {
  return defineMiddleware(async (c, next) => {
    const header = c.req.header('content-type');
    const ct = header === '' ? undefined : header;
    if (c.req.method === 'GET' && ct !== undefined) {
      throw new HTTPException(415, {
        message: 'Unsupported Media Type',
        cause: {
          code: 'api/unsupported-media-type',
          detail: `GET requests cannot have a content type header`,
        },
      });
    }
    if (args.length === 2) {
      verifyContentType(ct, args[0]);
    }

    const contentType = ct === undefined ? null : parseContentType(ct);
    let body: unknown = null;

    switch (contentType?.type) {
      case 'application/json':
        try {
          body = await c.req.json();
        } catch {
          throw new HTTPException(400, {
            message: 'Invalid JSON body',
            cause: {
              code: 'api/invalid-json',
              detail: 'Request body must be valid JSON.',
            },
          });
        }
        break;
      case 'application/x-www-form-urlencoded':
      case 'multipart/form-data':
        body = await c.req.parseBody({ all: true });
        break;
      default:
        body = {};
    }

    // A header is read by its name in any case, as HTTP compares header names.
    const sources: Record<
      Exclude<FieldSource, 'body'>,
      (name: string) => string | string[] | undefined
    > = {
      query: (name) => c.req.query(name),
      queries: (name) => c.req.queries(name),
      params: (name) => c.req.param(name),
      headers: (name) => c.req.header(name),
    };
    const read = (from: Selection) => {
      if (from.kind === 'body') return body;
      if (from.source !== 'body') return sources[from.source](from.name);
      // Whole-body schemas may accept any JSON value; a field selector requires an object.
      if (!isRecord(body)) {
        throw new HTTPException(400, {
          message: 'Invalid request body',
          cause: {
            code: 'api/invalid-body',
            detail: 'Request body must be an object when selecting fields.',
          },
        });
      }
      return body[from.name];
    };

    const fields = (args.length === 1 ? args[0] : args[1])(payload);
    const input = Object.fromEntries(
      Object.entries(fields).map(([key, against]) => [
        key,
        read(against[selection]),
      ]),
    );

    c.set('input', await parse(z.object(fields), input));
    await next();
  });
}

/** Parse any Zod schema asynchronously, throwing a structured HTTP 400 on rejection. */
export async function parse<T extends z.ZodType>(
  schema: T,
  input: unknown,
): Promise<z.output<T>> {
  const result = await schema.safeParseAsync(input);
  if (!result.success) {
    const { fieldErrors, formErrors } = z.flattenError(
      result.error,
      (issue) => ({
        message: issue.message,
        code: issue.code,
        path: issue.path.join('.'),
      }),
    );
    const error = new HTTPException(400, {
      message: 'Validation failed',
      cause: {
        code: 'api/validation-failed',
        detail: 'The input data is invalid',
        errors: fieldErrors,
        formErrors,
      },
    });
    throw error;
  }
  return result.data;
}

export const openapi: typeof validate = validate;

/** Enforce a request content type without reading or validating its body. */
export const consume = (contentType: ContentType): MiddlewareHandler => {
  return defineMiddleware(async (context, next) => {
    verifyContentType(context.req.header('content-type'), contentType);
    await next();
  });
};

function parseContentType(header: string) {
  const contentType = safeParse(header);
  if (!contentType.type) {
    throw new HTTPException(415, {
      message: 'Unsupported Media Type',
      cause: {
        code: 'api/unsupported-media-type',
        detail: 'Invalid content type header',
      },
    });
  }
  return contentType;
}

export function verifyContentType(
  actual: string | undefined,
  expected: ContentType,
): asserts actual is ContentType {
  if (actual === undefined || actual === '') {
    throw new HTTPException(415, {
      message: 'Unsupported Media Type',
      cause: {
        code: 'api/unsupported-media-type',
        detail: 'Missing content type header',
      },
    });
  }
  const { type: incomingContentType } = parseContentType(actual);
  if (incomingContentType !== expected) {
    throw new HTTPException(415, {
      message: 'Unsupported Media Type',
      cause: {
        code: 'api/unsupported-media-type',
        detail: `Expected content type: ${expected}, but got: ${incomingContentType}`,
      },
    });
  }
}
