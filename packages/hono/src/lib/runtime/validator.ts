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

/** A request source that holds named values. */
type FieldSource = 'body' | 'query' | 'queries' | 'params' | 'headers';

/** `payload.<source>.<name>`: the value `name` of one request source. */
class FieldSelect {
  readonly #source: FieldSource;
  readonly #name: string;

  constructor(source: FieldSource, name: string) {
    this.#source = source;
    this.#name = name;
  }

  get source(): FieldSource {
    return this.#source;
  }

  get name(): string {
    return this.#name;
  }
}

/**
 * The names of one request source: each one reads a `FieldSelect`. TypeScript
 * reads a name that every object has before an index signature, so
 * `payload.query.constructor` would be a `Function`; a source declares each as
 * the `FieldSelect` that it is.
 */
type Source = {
  readonly [name: string]: FieldSelect;
  readonly constructor: FieldSelect;
  readonly hasOwnProperty: FieldSelect;
  readonly isPrototypeOf: FieldSelect;
  readonly propertyIsEnumerable: FieldSelect;
  readonly toLocaleString: FieldSelect;
  readonly toString: FieldSelect;
  readonly valueOf: FieldSelect;
};

/**
 * The request body: `payload.body` selects it whole, `payload.body.<name>` one
 * of its fields. The private member makes the class nominal, so no other
 * object, such as `payload.query` or `{}`, is a select of the whole body. It
 * declares the names of a `Source` that are methods of every object, since a
 * member of this class comes before the same member of `Source`.
 */
class Body {
  readonly [name: string]: FieldSelect;
  readonly hasOwnProperty: FieldSelect = bodyField('hasOwnProperty');
  readonly isPrototypeOf: FieldSelect = bodyField('isPrototypeOf');
  readonly propertyIsEnumerable: FieldSelect = bodyField(
    'propertyIsEnumerable',
  );
  readonly toLocaleString: FieldSelect = bodyField('toLocaleString');
  readonly toString: FieldSelect = bodyField('toString');
  readonly valueOf: FieldSelect = bodyField('valueOf');
  readonly #whole = true;
}

function bodyField(name: string): FieldSelect {
  return new FieldSelect('body', name);
}

/** The request sources that a selector reads. */
interface Payload {
  body: Source & Body;
  query: Source;
  queries: Source;
  params: Source;
  headers: Source;
}

/**
 * What a read such as `payload.query.page` gives, as the caller's own compiler
 * types it: `FieldSelect`, or `FieldSelect | undefined` for a caller that
 * compiles with `noUncheckedIndexedAccess`. The declaration file keeps the type
 * query, so each caller resolves it with its own flag; `value` stands for any
 * name that `Source` does not declare.
 */
type NamedRead = typeof payload.query.value;

/**
 * One field of the input: the request value it reads, one named value or the
 * whole body, and the schema that parses it. A select that can be `undefined`
 * is a type error for a caller without `noUncheckedIndexedAccess`. With the
 * flag it has the type of every named read, so it compiles, and `Selecting`
 * refuses only a field whose select is `undefined` alone.
 */
interface Field {
  select: NamedRead | Body;
  against: z.ZodType;
}

/** An object of fields: no primitive, and no list. */
type Fields<T> = object & { [K in keyof T]: Field };
type Selecting<T extends Fields<T>> = T extends readonly unknown[]
  ? never
  : {
      [K in keyof T]: K extends '__proto__'
        ? never
        : [T[K]['select']] extends [undefined]
          ? never
          : unknown;
    };
type Shape<T extends Fields<T>> = { [K in keyof T]: T[K]['against'] };
type Selector<T extends Fields<T>> = (payload: Payload) => T & Selecting<T>;
type ValidateMiddleware<T extends Fields<T>> = MiddlewareHandler<{
  Variables: { input: z.output<z.ZodObject<Shape<T>>> };
}>;

/**
 * The target of a source's Proxy. The Proxy answers every name itself; these
 * values give the target the type of a source, so no type assertion does.
 */
function objectNames(source: FieldSource): Source {
  return {
    constructor: new FieldSelect(source, 'constructor'),
    hasOwnProperty: new FieldSelect(source, 'hasOwnProperty'),
    isPrototypeOf: new FieldSelect(source, 'isPrototypeOf'),
    propertyIsEnumerable: new FieldSelect(source, 'propertyIsEnumerable'),
    toLocaleString: new FieldSelect(source, 'toLocaleString'),
    toString: new FieldSelect(source, 'toString'),
    valueOf: new FieldSelect(source, 'valueOf'),
  } satisfies Record<keyof typeof Object.prototype, FieldSelect>;
}

/** Every name of `source` reads a `FieldSelect` of that name. */
function names<T extends object>(source: FieldSource, target: T): T {
  return new Proxy(target, {
    get: (_target, name) =>
      typeof name === 'string' ? new FieldSelect(source, name) : undefined,
  });
}

const payload: Payload = {
  body: names('body', Object.assign(new Body(), objectNames('body'))),
  query: names('query', objectNames('query')),
  queries: names('queries', objectNames('queries')),
  params: names('params', objectNames('params')),
  headers: names('headers', objectNames('headers')),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * TypeScript proves the schema that the loop of `validate` writes under each
 * name, and cannot prove that a loop wrote every name. This checks the second
 * at run time, so no type assertion claims it.
 */
function hasEveryField<T extends Fields<T>>(
  shape: Partial<Shape<T>>,
  fields: T,
): shape is Shape<T> {
  return Object.keys(fields).every((name) => Object.hasOwn(shape, name));
}

/** Validate selected request values and expose Zod's parsed output as `c.var.input`. */
export function validate<T extends Fields<T>>(
  selector: Selector<T>,
): ValidateMiddleware<T>;
/** Enforce a content type before validating the selected request values. */
export function validate<T extends Fields<T>>(
  expectedContentType: ContentType,
  selector: Selector<T>,
): ValidateMiddleware<T>;
export function validate<T extends Fields<T>>(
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
    const read = (select: Field['select']) => {
      if (select instanceof Body) return body;
      // A select that is no value of payload reads nothing, so its schema
      // decides. A throw here would be a 500 in every route's document.
      if (!(select instanceof FieldSelect)) return undefined;
      if (select.source !== 'body') return sources[select.source](select.name);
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
      // A name that every object has, such as constructor, is a value of the
      // body only when the request sent it.
      return Object.hasOwn(body, select.name) ? body[select.name] : undefined;
    };

    const fields: T = (args.length === 1 ? args[0] : args[1])(payload);
    const shape: Partial<Shape<T>> = {};
    const input: Record<string, unknown> = {};
    for (const name in fields) {
      // A field is the selector's own: an object with a prototype of fields has none.
      if (!Object.hasOwn(fields, name)) continue;
      shape[name] = fields[name].against;
      input[name] = read(fields[name].select);
    }
    // Without a schema for every field, no request parses.
    const schema = hasEveryField(shape, fields) ? z.object(shape) : z.never();

    c.set('input', await parse(schema, input));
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
