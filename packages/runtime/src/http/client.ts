import { z } from 'zod';

import {
  type OutputType,
  type Unionize,
  fetchType,
  parse,
} from './dispatcher.ts';
import { type Interceptor, createHeadersInterceptor } from './interceptors.ts';
import {
  type ItemOf,
  type Page,
  PagePromise,
  type PageRequestOptions,
  type Pagination,
  createPage,
} from './page.ts';
import { type ParseError, parseInput } from './parser.ts';
import type { HeadersInit, RequestConfig } from './request.ts';
import {
  APIResponse,
  type ProblematicResponse,
  type SuccessfulResponse,
} from './response.ts';
import {
  type RuntimeSecuritySchemes,
  type SecurityCredential,
  createSecurityInterceptor,
} from './security.ts';

export interface DispatchOptions {
  interceptors: Interceptor[];
  fetch: z.infer<typeof fetchType>;
  baseUrl: string;
  signal?: AbortSignal;
}

/** One operation of a generated SDK's endpoint table. */
export interface Route {
  schema: z.ZodType;
  output: OutputType[];
  security: readonly Record<string, readonly string[]>[];
  toRequest(input: unknown, baseUrl: string): RequestConfig;
  dispatch(input: unknown, options: DispatchOptions): Promise<unknown>;
  /** Present when the operation pages; `request()` then resolves to a Page. */
  pagination?: Pagination;
}

/** What a generated SDK knows about its API: its endpoint table, servers and security. */
export interface Api {
  routes: Record<string, Route>;
  /** The spec's server URLs with their variables' defaults. */
  servers: readonly string[];
  securitySchemes: RuntimeSecuritySchemes;
  /** Validates `credentials`: one optional entry per security scheme. */
  credentials: z.ZodType<Record<string, SecurityCredential | undefined>>;
}

type BaseUrl = string | (() => string | Promise<string>);

/** A spec with two or more servers has no single default, so the caller picks one. */
type BaseUrlSetting<A extends Api> = A['servers'] extends readonly [
  unknown,
  unknown,
  ...unknown[],
]
  ? { baseUrl: BaseUrl }
  : { baseUrl?: BaseUrl };

type CredentialsSetting<A extends Api> =
  keyof A['securitySchemes'] extends never
    ? unknown
    : { credentials?: z.input<A['credentials']> };

export type ClientSettings<A extends Api> = BaseUrlSetting<A> &
  CredentialsSetting<A> & {
    headers?: Record<string, string>;
    fetch?: (request: Request) => Promise<Response>;
    /** Skip request input validation. Settings and TypeScript types still enforce correct usage. */
    skipValidation?: boolean;
  };

export interface RequestOptions {
  signal?: AbortSignal;
  headers?: HeadersInit;
}

type DispatchReturn<A extends Api, E extends keyof A['routes']> = Awaited<
  ReturnType<A['routes'][E]['dispatch']>
>;

export type InferData<A extends Api, E extends keyof A['routes']> =
  DispatchReturn<A, E> extends APIResponse<infer D> ? D : DispatchReturn<A, E>;

/**
 * What `request()` resolves to: the first Page for an operation that pages,
 * its output otherwise. Distributive over `E`, so for a generic `E` TypeScript
 * reads it through `E`'s constraint.
 */
type RouteResult<A extends Api, E extends keyof A['routes']> = E extends unknown
  ? A['routes'][E] extends { pagination: { items: infer P extends string } }
    ? Page<InferData<A, E>, ItemOf<InferData<A, E>, P>>
    : InferData<A, E>
  : never;

/**
 * What `client.request(endpoint)` returns: a promise of the result that, for
 * an operation that pages, is also an async iterable of every item. An
 * interface, not an intersection, so TypeScript awaits it for a generic
 * endpoint too.
 */
export interface RequestPromise<Result> extends Promise<Result> {
  [Symbol.asyncIterator]: Result extends AsyncIterable<infer Item>
    ? () => AsyncIterator<Item>
    : undefined;
}

export type EndpointsOf<A extends Api> = {
  [E in keyof A['routes']]: {
    input: z.input<A['routes'][E]['schema']>;
    output: InferData<A, E>;
    /** What `request()` resolves to: the first Page for an operation that pages, its output otherwise. */
    result: RouteResult<A, E>;
    error:
      | Extract<Unionize<A['routes'][E]['output']>, ProblematicResponse>
      | ParseError<A['routes'][E]['schema']>;
  };
};

const baseUrlSchema = z
  .union([
    z.string(),
    z.custom<() => string | Promise<string>>(
      (value) => typeof value === 'function',
    ),
  ])
  .transform(async (baseUrl, ctx) => {
    const value = typeof baseUrl === 'function' ? await baseUrl() : baseUrl;
    if (typeof value !== 'string') {
      ctx.addIssue({
        code: 'custom',
        message: 'baseUrl must resolve to a string',
      });
      return z.NEVER;
    }
    if (/^[a-z][a-z\d+.-]*:/i.test(value)) {
      return value;
    }
    const page: unknown = Reflect.get(globalThis, 'location');
    if (
      typeof page !== 'object' ||
      page === null ||
      !('href' in page) ||
      typeof page.href !== 'string'
    ) {
      throw new TypeError(
        `baseUrl "${value}" is relative, and there is no page location to resolve it against.`,
      );
    }
    return new URL(value, page.href).href;
  });

function settingsSchema(api: Api) {
  const [server, ...others] = api.servers;
  return z.object({
    // OpenAPI 3.2: a spec without servers is served from "/".
    baseUrl:
      others.length > 0 ? baseUrlSchema : baseUrlSchema.prefault(server ?? '/'),
    headers: z.record(z.string(), z.string()).optional(),
    fetch: fetchType,
    skipValidation: z.boolean().optional(),
    credentials: api.credentials.optional(),
  });
}

export class Client<A extends Api> {
  readonly api: A;
  options: ClientSettings<A>;
  readonly #settings: ReturnType<typeof settingsSchema>;

  constructor(api: A, options: ClientSettings<A>) {
    this.api = api;
    this.options = options;
    this.#settings = settingsSchema(api);
  }

  /** The settings, validated, with baseUrl resolved. */
  async settings(): Promise<{
    baseUrl: string;
    headers?: Record<string, string> | undefined;
    fetch?: z.infer<typeof fetchType> | undefined;
    skipValidation?: boolean | undefined;
    credentials?: Record<string, SecurityCredential | undefined> | undefined;
  }> {
    return this.#settings.parseAsync(this.options);
  }

  /**
   * Sends a request and returns the unwrapped response data, or, for an
   * operation that pages, its first Page.
   */
  request<const E extends keyof A['routes'] & string>(
    endpoint: E,
    input: z.input<A['routes'][E]['schema']>,
    options?: RequestOptions,
  ): RequestPromise<EndpointsOf<A>[E]['result']>;
  request(
    endpoint: string,
    input: unknown,
    options?: RequestOptions,
  ): Promise<unknown> {
    const pagination = this.api.routes[endpoint]?.pagination;
    if (pagination) {
      return new PagePromise(
        firstPage(this, endpoint, input, pagination, options),
      );
    }
    return send(this, endpoint, input, options).then((result): unknown =>
      result instanceof APIResponse ? result.data : result,
    );
  }

  /** Builds a ready-to-send request without sending it. */
  async prepare<const E extends keyof A['routes'] & string>(
    endpoint: E,
    input: z.input<A['routes'][E]['schema']>,
    options?: RequestOptions,
  ): Promise<
    RequestConfig & {
      parse: (response: Response) => Promise<DispatchReturn<A, E>>;
    }
  > {
    return prepare(this, endpoint, input, options);
  }

  async defaultHeaders(): Promise<Record<string, string>> {
    const settings = await this.settings();
    return { ...settings.headers };
  }

  setOptions(options: Partial<ClientSettings<A>>): void {
    this.options = { ...this.options, ...options };
  }
}

export function createClient<A extends Api>(
  api: A,
  settings: ClientSettings<A>,
): Client<A> {
  return new Client(api, settings);
}

async function firstPage(
  client: Client<Api>,
  endpoint: string,
  input: unknown,
  pagination: Pagination,
  options: RequestOptions | undefined,
) {
  if (typeof input !== 'object' || input === null) {
    throw new TypeError(
      `${endpoint} pages through its input, so the input must be an object`,
    );
  }
  const fetchPage = async (
    pageInput: Record<string, unknown>,
    pageOptions: PageRequestOptions | undefined,
  ) => {
    const result = await send(client, endpoint, pageInput, {
      ...options,
      ...pageOptions,
    });
    if (
      !(result instanceof APIResponse) ||
      result.status !== pagination.statusCode
    ) {
      throw result;
    }
    const data: unknown = result.data;
    if (typeof data !== 'object' || data === null) {
      throw new TypeError(`${endpoint} answered a page that is not an object`);
    }
    return createPage(data, pageInput, pagination, fetchPage);
  };
  return fetchPage(Object.fromEntries(Object.entries(input)), undefined);
}

function interceptorsFor(
  route: Route,
  settings: Awaited<ReturnType<Client<Api>['settings']>>,
  api: Api,
  options: RequestOptions | undefined,
) {
  return [
    createHeadersInterceptor({ ...settings.headers }, options?.headers ?? {}),
    createSecurityInterceptor(
      route.security,
      settings.credentials,
      api.securitySchemes,
    ),
  ];
}

/**
 * Sends a validated request with the client's settings and returns the
 * response status class (status, headers, data). Throws `APIError` on
 * non-ok responses.
 */
export async function request<
  A extends Api,
  const E extends keyof A['routes'] & string,
>(
  client: Client<A>,
  endpoint: E,
  input: z.input<A['routes'][E]['schema']>,
  options?: RequestOptions,
): Promise<DispatchReturn<A, E>>;
export async function request(
  client: Client<Api>,
  endpoint: string,
  input: unknown,
  options?: RequestOptions,
): Promise<unknown> {
  return send(client, endpoint, input, options);
}

function routeOf(api: Api, endpoint: string) {
  const route = api.routes[endpoint];
  if (route === undefined) {
    throw new Error(`The api has no endpoint '${endpoint}'`);
  }
  return route;
}

async function send(
  client: Client<Api>,
  endpoint: string,
  input: unknown,
  options: RequestOptions | undefined,
) {
  const route = routeOf(client.api, endpoint);
  const settings = await client.settings();
  const parsedInput = settings.skipValidation
    ? input
    : parseInput(route.schema, input);
  return route.dispatch(parsedInput, {
    fetch: settings.fetch,
    baseUrl: settings.baseUrl,
    interceptors: interceptorsFor(route, settings, client.api, options),
    ...(options?.signal ? { signal: options.signal } : {}),
  });
}

/**
 * Builds a validated `RequestConfig` (url + init) with a `parse` function
 * attached, without sending it.
 */
export async function prepare<
  A extends Api,
  const E extends keyof A['routes'] & string,
>(
  client: Client<A>,
  endpoint: E,
  input: z.input<A['routes'][E]['schema']>,
  options?: RequestOptions,
): Promise<
  RequestConfig & {
    parse: (response: Response) => Promise<DispatchReturn<A, E>>;
  }
>;
export async function prepare(
  client: Client<Api>,
  endpoint: string,
  input: unknown,
  options?: RequestOptions,
): Promise<
  RequestConfig & { parse: (response: Response) => Promise<unknown> }
> {
  const route = routeOf(client.api, endpoint);
  const settings = await client.settings();
  const parsedInput = settings.skipValidation
    ? input
    : parseInput(route.schema, input);
  let config = route.toRequest(parsedInput, settings.baseUrl);
  if (options?.signal) {
    config = { ...config, init: { ...config.init, signal: options.signal } };
  }
  for (const interceptor of interceptorsFor(
    route,
    settings,
    client.api,
    options,
  )) {
    if (interceptor.before) {
      config = await interceptor.before(config);
    }
  }
  return {
    ...config,
    parse: (response: Response) => parse(route.output, response),
  };
}
