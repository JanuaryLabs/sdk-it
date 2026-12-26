import { type Tool, jsonSchema, tool } from 'ai';
import type { TagObject } from 'openapi3-ts/oas32';
import { z } from 'zod';

import type { Method as OperationMethod } from '@sdk-it/core';
import * as http from '@sdk-it/runtime';
import {
  Dispatcher,
  type HeadersInit,
  type Method,
  type OutputType,
  type Parser,
  binary,
  bodyless,
  buffered,
  chunked,
  createHeadersInterceptor,
  empty,
  fetchType,
  formdata,
  json,
  parseInput,
  sse,
  text,
  toRequest,
  urlencoded,
} from '@sdk-it/runtime';
import {
  type IR,
  type RequestEncoding,
  type ResponseBody,
  type TunedOperationObject,
  carriesBinary,
  forEachOperation,
  inputEndpoint,
  inputName,
  loadSpec,
  operationInputs,
  statusRange,
  toIR,
} from '@sdk-it/spec';

import { schemaToZod } from './zod.ts';

const bodyParser: Record<ResponseBody, Parser> = {
  json: buffered('json'),
  text: buffered('text'),
  binary: buffered('binary'),
  empty: bodyless,
  stream: chunked,
  sse,
};

const statusClasses = Object.values(http).filter(
  (value) => 'status' in value && typeof value.status === 'number',
);

function toOutputs(operation: TunedOperationObject): OutputType[] {
  return Object.entries(operation.responses).flatMap<OutputType>(
    ([status, response]) => {
      const parser = bodyParser[response['x-body']];
      const range = statusRange(status);
      if (range) {
        const type = range === '2XX' ? http.APIResponse : http.APIError;
        return [{ type, parser, range }];
      }
      const type = statusClasses.find((it) => it.status === Number(status));
      return type ? [{ type, parser }] : [];
    },
  );
}

const callable: z.ZodCustom<
  () => string | Promise<string>,
  () => string | Promise<string>
> = z.custom<() => string | Promise<string>>(
  (value) => typeof value === 'function',
);

const baseUrlSchema: z.ZodPipe<
  z.ZodUnion<readonly [z.ZodString, typeof callable]>,
  z.ZodTransform<string, string | (() => string | Promise<string>)>
> = z.union([z.string(), callable]).transform(async (baseUrl, ctx) => {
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

const optionsSchema: z.ZodObject<{
  token: z.ZodPipe<
    z.ZodOptional<z.ZodUnion<readonly [z.ZodString, typeof callable]>>,
    z.ZodTransform<
      string | undefined,
      string | (() => string | Promise<string>) | undefined
    >
  >;
  fetch: typeof fetchType;
  baseUrl: typeof baseUrlSchema;
  headers: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
}> = z.object({
  token: z
    .union([z.string(), callable])
    .optional()
    .transform(async (token, ctx) => {
      if (token === undefined || token === '') return undefined;
      const value = typeof token === 'function' ? await token() : token;
      if (typeof value !== 'string') {
        ctx.addIssue({
          code: 'custom',
          message: 'token must resolve to a string',
        });
        return z.NEVER;
      }
      return `Bearer ${value}`;
    }),
  fetch: fetchType,
  baseUrl: baseUrlSchema,
  headers: z.record(z.string(), z.string()).optional(),
});

export type ClientOptions = z.input<typeof optionsSchema>;

/** One way to call an operation of the spec, under its endpoint key in `Client.schemas`. */
export interface Endpoint extends Pick<http.Route, 'schema' | 'output'> {
  operationId: string;
  dispatch(
    input: object,
    options: http.DispatchOptions,
  ): Promise<http.APIResponse>;
}

function endpointAt(schemas: Record<string, Endpoint>, key: string) {
  const endpoint = schemas[key];
  if (endpoint === undefined) {
    throw new TypeError(`The spec has no endpoint '${key}'`);
  }
  return endpoint;
}

export class Client {
  public options: ClientOptions;
  public schemas: Record<string, Endpoint>;
  constructor(options: ClientOptions, schemas: Record<string, Endpoint>) {
    this.options = options;
    this.schemas = schemas;
  }

  async request(
    endpoint: string,
    input: unknown,
    options?: { signal?: AbortSignal; headers?: HeadersInit },
  ): Promise<http.APIResponse> {
    const route = endpointAt(this.schemas, endpoint);
    const withDefaultInputs: unknown = Object.assign(
      {},
      this.#defaultInputs,
      input,
    );
    const parsedInput = parseInput(route.schema, withDefaultInputs);
    if (typeof parsedInput !== 'object' || parsedInput === null) {
      throw new TypeError(
        `The input schema of '${endpoint}' gives a value that is not an object`,
      );
    }
    const clientOptions = await optionsSchema.parseAsync(this.options);
    return route.dispatch(parsedInput, {
      fetch: clientOptions.fetch,
      baseUrl: clientOptions.baseUrl,
      interceptors: [
        createHeadersInterceptor(
          await this.#defaultHeaders(),
          options?.headers ?? {},
        ),
      ],
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  }

  async #defaultHeaders() {
    const clientOptions = await optionsSchema.parseAsync(this.options);
    return {
      authorization: clientOptions['token'],
      ...clientOptions.headers,
    };
  }

  get #defaultInputs() {
    return {};
  }

  setOptions(options: Partial<ClientOptions>): void {
    this.options = {
      ...this.options,
      ...options,
    };
  }
}

const httpMethods: Record<OperationMethod, Method> = {
  get: 'GET',
  post: 'POST',
  put: 'PUT',
  patch: 'PATCH',
  delete: 'DELETE',
  trace: 'TRACE',
  head: 'HEAD',
};

const serializers: Record<RequestEncoding, typeof json> = {
  json,
  urlencoded,
  formdata,
  text,
  binary,
  empty,
};

export function createRpc(
  ir: IR,
  options: Partial<ClientOptions> = {},
): Client {
  const schemas: Record<string, Endpoint> = {};
  forEachOperation(ir, (entry, operation) => {
    const method = httpMethods[entry.method];
    for (const sent of operationInputs(ir, operation)) {
      schemas[inputEndpoint(`${method} ${entry.path}`, sent)] = {
        operationId: operation.operationId,
        output: toOutputs(operation),
        schema: schemaToZod(sent.schema, ir, { required: true }),
        async dispatch(input, options) {
          const dispatcher = new Dispatcher(
            options.interceptors,
            options.fetch,
          );
          const request = toRequest(
            method,
            entry.path,
            serializers[sent.encoding](input, {
              contentType: sent.contentType,
              inputHeaders: sent.header,
              inputQuery: sent.query,
              inputBody: sent.body,
              inputParams: sent.path,
            }),
            options.baseUrl,
          );
          return dispatcher.send(request, this.output, options.signal);
        },
      };
    }
  });

  const baseUrl = options.baseUrl ?? ir.servers.at(0)?.url;
  if (baseUrl === undefined) {
    throw new Error('rpc: the spec declares no servers; pass options.baseUrl');
  }
  return new Client({ ...options, baseUrl }, schemas);
}

export async function rpc(
  openapi: string,
  options?: Partial<ClientOptions>,
): Promise<Client> {
  const { spec } = await loadSpec(openapi);
  const ir = await toIR({
    spec,
    responses: { flattenErrorResponses: true },
  });
  return createRpc(ir, options);
}

export async function toAgents(
  openapi: string,
  options: ClientOptions & {
    useTools?: 'defined';
  },
): Promise<
  Record<
    string,
    { id: string; instructions?: string; tools: Record<string, Tool> }
  >
> {
  const { spec } = await loadSpec(openapi);
  const ir = await toIR({
    spec,
    responses: { flattenErrorResponses: true },
  });
  const client = createRpc(ir, options);
  const groups: Record<
    string,
    { tools: Record<string, Tool>; definition: TagObject }
  > = {};

  forEachOperation(ir, (entry, operation) => {
    const tagDef = ir.tags.find((tag) => tag.name === entry.tag);
    if (!tagDef) {
      // normalize-tags gives every operation's tag a definition.
      throw new Error(`The IR defines no tag ${entry.tag}`);
    }

    const group = (groups[entry.tag] ??= { tools: {}, definition: tagDef });
    const endpoint = `${entry.method.toUpperCase()} ${entry.path}`;
    const toolInfo = operation['x-tool'];

    let includeTool = true;
    if (options.useTools === 'defined') {
      includeTool = !!toolInfo;
    }
    if (includeTool) {
      const name =
        toolInfo?.name === undefined || toolInfo.name === ''
          ? operation['x-fn-name']
          : toolInfo.name;
      for (const sent of operationInputs(ir, operation)) {
        if (carriesBinary(ir, sent)) {
          continue;
        }
        const key = inputEndpoint(endpoint, sent);
        const description =
          [toolInfo?.description, operation.description].find(Boolean) ??
          operation.summary;
        group.tools[inputName(name, sent)] = tool({
          type: 'function',
          ...(description === undefined ? {} : { description }),
          inputSchema: toToolSchema(endpointAt(client.schemas, key).schema),
          execute: async (input) => {
            const response = await client.request(key, input);
            return JSON.stringify(response);
          },
        });
      }
    }
  });
  // Each agent is ToolLoopAgent settings: new ToolLoopAgent({ model, ...agent }).
  const agents: Record<
    string,
    { id: string; instructions?: string; tools: Record<string, Tool> }
  > = {};
  for (const [agentName, { tools, definition }] of Object.entries(groups)) {
    // The tag's x-name, else its display name; its x-instructions, else its
    // description. The TypeScript generator's agentSettings repeats this rule.
    const id =
      authoredText(definition, 'x-name') ??
      definition.summary ??
      definition.name;
    const instructions =
      authoredText(definition, 'x-instructions') ?? definition.description;
    agents[agentName] =
      instructions === undefined ? { id, tools } : { id, instructions, tools };
  }

  return agents;
}

function authoredText(
  definition: TagObject,
  key: 'x-name' | 'x-instructions',
): string | undefined {
  const text: unknown = definition[key];
  return typeof text === 'string' ? text : undefined;
}

const TOOL_COERCE_MARKER = 'x-sdkit-tool-coerce';

/**
 * Rebuild JSON tool-call values into what the zod schema validates: date
 * params are z.date()/z.coerce.date(), which JSON cannot carry. Without this,
 * every tool call shaped exactly as the advertised schema instructs would be
 * rejected by the validator.
 */
function coerceToolValue(
  value: unknown,
  schema: z.core.JSONSchema._JSONSchema | undefined,
): unknown {
  if (typeof schema !== 'object' || value === null || value === undefined) {
    return value;
  }
  const marker = schema[TOOL_COERCE_MARKER];
  if (marker === 'date' && typeof value === 'string') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date;
  }
  if (Array.isArray(value)) {
    const { items = false, additionalItems } = schema;
    if (Array.isArray(items)) {
      return value.map((item, index) =>
        coerceToolValue(item, items[index] ?? additionalItems),
      );
    }
    return items === false
      ? value
      : value.map((item) => coerceToolValue(item, items));
  }
  const { properties, additionalProperties = false } = schema;
  if (
    typeof value === 'object' &&
    (properties !== undefined || additionalProperties !== false)
  ) {
    const out: Record<string, unknown> = { ...value };
    for (const [key, propValue] of Object.entries(out)) {
      out[key] = coerceToolValue(
        propValue,
        properties?.[key] ?? additionalProperties,
      );
    }
    return out;
  }
  for (const members of [schema.anyOf, schema.oneOf, schema.allOf]) {
    for (const member of members ?? []) {
      const coerced = coerceToolValue(value, member);
      if (coerced !== value) return coerced;
    }
  }
  return value;
}

/**
 * The ai SDK serializes zod schemas with `unrepresentable: 'throw'`, so a
 * schema containing date/custom/transform (coerce-date, binary inputs) would
 * crash every agent invocation. Precompute a serializable JSON schema and keep
 * argument validation on the zod schema.
 */
function toToolSchema(schema: z.ZodType) {
  const marked = z.toJSONSchema(schema, {
    target: 'draft-7',
    io: 'input',
    unrepresentable: 'any',
    override(ctx) {
      const def = ctx.zodSchema._zod.def;
      const json = ctx.jsonSchema;
      if (def.type === 'date') {
        json.type = 'string';
        json.format = 'date-time';
        json[TOOL_COERCE_MARKER] = 'date';
      }
    },
  });
  const advertised: unknown = JSON.parse(
    JSON.stringify(marked, (key, value: unknown) =>
      key === TOOL_COERCE_MARKER ? undefined : value,
    ),
  );
  if (typeof advertised !== 'object' || advertised === null) {
    throw new TypeError('The JSON schema of a tool input is not an object');
  }
  return jsonSchema(advertised, {
    validate: (value) => {
      const coerced = coerceToolValue(value, marked);
      const result = schema.safeParse(coerced);
      // Return the input-form value, not result.data: Client.request runs
      // parseInput itself, so returning the parsed output here would apply
      // schema transforms twice.
      return result.success
        ? { success: true, value: coerced }
        : { success: false, error: result.error };
    },
  });
}
