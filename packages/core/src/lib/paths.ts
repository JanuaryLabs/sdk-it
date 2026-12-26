import { isDeepStrictEqual } from 'node:util';
import type {
  HeaderObject,
  OperationObject,
  ParameterObject,
  PathsObject,
  ReferenceObject,
  ResponseObject,
  ResponsesObject,
  SchemaObject,
  SecurityRequirementObject,
} from 'openapi3-ts/oas31';

import {
  $types,
  type DerivedProps,
  type DerivedType,
  type DerivedValue,
  type PrimitiveBody,
} from './derived-type.ts';
import { pointerTokens, valueAtPointer } from './json-pointer.ts';
import { cleanRef, followRef, isRef } from './ref.ts';
import { isEmpty, sortArray, sortObjectKeys } from './utils.ts';
import type { ZodEvaluator } from './zod-jsonschema.ts';

/** What a response sends: what its source derives to, or a body its analyzer names. */
type ResponseBody = DerivedValue | PrimitiveBody;

/** Whether `body` is one type and not the properties of an object. */
function isType(
  body: DerivedType | PrimitiveBody | DerivedProps,
): body is DerivedType | PrimitiveBody {
  return $types in body;
}

export type OperationInfo = {
  tool?: string;
  toolDescription?: string;
  summary?: string;
  description?: string;
  tags?: string[];
  security?: SecurityRequirementObject[];
};
export type Method =
  'get' | 'post' | 'put' | 'patch' | 'delete' | 'trace' | 'head';

export const methods = [
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'trace',
  'head',
] as const;
const semanticSources = [
  'query',
  'queries',
  'body',
  'params',
  'headers',
] as const;
export type SemanticSource = (typeof semanticSources)[number];

const semanticSourceSet: ReadonlySet<string> = new Set(semanticSources);

export function isSemanticSource(value: string): value is SemanticSource {
  return semanticSourceSet.has(value);
}

const semanticSourceToOpenAPI = {
  queries: 'query',
  query: 'query',
  headers: 'header',
  params: 'path',
} as const;
/**
 * A binding of its route file that an `against` reads: an `import * as
 * <name>` namespace, or the export `property` of a named import. Paths
 * resolves `specifier` from `referrer` (the route file's URL) through its
 * ZodEvaluator.
 */
export interface AgainstBinding {
  import: string;
  specifier: string;
  referrer: string;
  property?: string;
}

interface Validation {
  against: string;
  /** The bindings of its route file that `against` reads. */
  imports: AgainstBinding[];
}

/** A validator field that reads one named value, such as `payload.params('id', against)`. */
export interface FieldSelector extends Validation {
  kind: 'field';
  source: SemanticSource;
  name: string;
}

/** A validator field that reads the whole request body: `payload.body(against)`. */
export interface BodySelector extends Validation {
  kind: 'body';
}

export type Selector = FieldSelector | BodySelector;

interface RequestBody {
  required: boolean;
  schema: SchemaObject;
}

/** The object body a validator's body fields describe, if it reads any. */
function fieldsBody(
  fields: Record<string, RequestBody>,
): RequestBody | undefined {
  const entries = Object.entries(sortObjectKeys(fields));
  if (entries.length === 0) {
    return undefined;
  }
  const required = entries
    .filter(([, field]) => field.required)
    .map(([name]) => name);
  return {
    required: required.length > 0,
    schema: {
      ...(required.length ? { required: sortArray(required) } : {}),
      type: 'object',
      properties: Object.fromEntries(
        entries.map(([name, field]) => [name, field.schema]),
      ),
    },
  };
}

interface ResponseItemBase {
  statusCode: string;
  contentType: string;
  headers: (string | Record<string, string[]>)[];
  middlewareName?: string;
}

/** A response body is either derived from source or given as an OpenAPI schema, never both. */
export type ResponseItem = ResponseItemBase &
  (
    | { response?: ResponseBody | undefined; schema?: never }
    | { schema: SchemaObject; response?: never }
  );

/** What the component of a middleware's response is named after. */
interface SharedResponse {
  middlewareName: string;
  statusCode: string;
  contentType: string;
}

export class Paths {
  #evaluator: ZodEvaluator;
  #sharedResponses = new Map<string, SchemaObject>();
  /** The response that each key of `#sharedResponses` stands for. */
  #sharedKeys = new Map<string, SharedResponse>();
  /** The schemas zod names with `.meta({ id })`, by id, across every operation. */
  #components = new Map<string, SchemaObject>();
  #operations: Array<{
    name: string;
    path: string;
    method: Method;
    selectors: Selector[];
    responses: ResponsesObject;
    contentType?: string;
    info: OperationInfo;
  }> = [];

  constructor(config: { evaluator: ZodEvaluator }) {
    this.#evaluator = config.evaluator;
  }

  addPath(
    name: string,
    path: string,
    method: Method,
    contentType: string | undefined,
    selectors: Selector[],
    responses: ResponseItem[],
    info: OperationInfo,
  ): this {
    const responsesObject = this.#responseItemToResponses(responses);

    this.#operations.push({
      name,
      path: this.#tunePath(path),
      ...(contentType === undefined ? {} : { contentType }),
      method,
      selectors,
      responses: responsesObject,
      info,
    });
    return this;
  }

  /**
   * The component key of `response`. OpenAPI's Components Object takes only
   * `^[a-zA-Z0-9\.\-_]+$` as a key, so `_` stands for any other character, and
   * two responses that this gives one key fail.
   */
  #sharedKey(response: SharedResponse): string {
    const { middlewareName, statusCode, contentType } = response;
    const key = `${middlewareName}${statusCode}_${contentType}`.replace(
      /[^\w.-]/gu,
      '_',
    );
    const holder = this.#sharedKeys.get(key);
    if (holder && !isDeepStrictEqual(holder, response)) {
      const responses = [holder, response].map(
        (it) =>
          `the ${it.statusCode} ${it.contentType} response of the middleware "${it.middlewareName}"`,
      );
      throw new Error(
        `Two responses share the component key "${key}": ${responses.join(' and ')}. A component key holds only a-z, A-Z, 0-9, ".", "_" and "-", and "_" stands for any other character; rename a middleware or change a media type.`,
      );
    }
    this.#sharedKeys.set(key, response);
    return key;
  }

  #responseItemToResponses(responses: ResponseItem[]): ResponsesObject {
    const responsesObject: Record<string, ResponseObject> = {};
    for (const item of responses) {
      const ct = item.contentType;
      let schema = item.schema ?? toSchema(item.response);

      // Every route points at one shared schema per middleware, status and
      // content type, which holds each distinct body the middleware sends.
      if (item.middlewareName !== undefined) {
        const sharedKey = this.#sharedKey({
          middlewareName: item.middlewareName,
          statusCode: item.statusCode,
          contentType: ct,
        });
        this.#sharedResponses.set(
          sharedKey,
          this.#withBody(this.#sharedResponses.get(sharedKey), schema),
        );
        schema = { $ref: `#/components/schemas/${sharedKey}` };
      }

      const contentSchema: SchemaObject | ReferenceObject =
        ct === 'application/octet-stream'
          ? { type: 'string', format: 'binary' }
          : schema;

      const existingResponse = responsesObject[item.statusCode];
      if (!existingResponse) {
        const headers = item.headers
          .flatMap<[string, string[]]>((header) =>
            typeof header === 'string'
              ? [[header, []]]
              : Object.entries(sortObjectKeys(header)),
          )
          // OpenAPI 3.2 Response Object: a response header named Content-Type SHALL be ignored.
          .filter(([name]) => name.toLowerCase() !== 'content-type');
        responsesObject[item.statusCode] = {
          description: `Response for ${item.statusCode}`,
          ...(ct === 'empty'
            ? {}
            : { content: { [ct]: { schema: contentSchema } } }),
          ...(headers.length
            ? {
                headers: Object.fromEntries(
                  headers.map(([name, values]): [string, HeaderObject] => [
                    name,
                    {
                      schema: {
                        type: 'string',
                        ...(values.length ? { enum: values } : {}),
                      },
                    },
                  ]),
                ),
              }
            : {}),
        } satisfies ResponseObject;
        continue;
      }
      if (ct === 'empty') {
        continue;
      }
      existingResponse.content ??= {};
      existingResponse.content[ct] = {
        schema: this.#withBody(
          existingResponse.content[ct]?.schema,
          contentSchema,
        ),
      };
    }
    return responsesObject;
  }

  /**
   * The schema of one status and content type that sends `body` beside what
   * `documented` holds: different bodies become a oneOf, and a reference
   * stays in place of an inline copy of its target, which oneOf would refuse
   * as a second match.
   */
  #withBody<T extends SchemaObject | ReferenceObject>(
    documented: T | undefined,
    body: T,
  ): T | SchemaObject {
    if (documented === undefined) {
      return body;
    }
    const union: SchemaObject =
      !isRef(documented) && documented.oneOf ? documented : {};
    const bodies = union.oneOf ?? [documented];
    if (bodies.some((it) => this.#leadsTo(it, body))) {
      return documented;
    }
    const others = bodies.filter((it) => !this.#leadsTo(body, it));
    return others.length === 0 ? body : { ...union, oneOf: [...others, body] };
  }

  /** Whether `schema` is `target`, or a reference whose chain reaches it. */
  #leadsTo(schema: unknown, target: SchemaObject | ReferenceObject): boolean {
    const followed = new Set<string>();
    let entry = schema;
    while (!isDeepStrictEqual(entry, target)) {
      // The keywords beside a schema's `$ref` apply too (OpenAPI 3.1), so a
      // reference that has some is not its target.
      if (!isRef(entry) || Object.keys(entry).length > 1) {
        return false;
      }
      const document = { components: { schemas: this.getSharedSchemas() } };
      if (followed.has(entry.$ref)) {
        // A cycle has no end to compare: followRef fails and names it.
        return isDeepStrictEqual(followRef(document, entry.$ref), target);
      }
      followed.add(entry.$ref);
      // followRef also fails on a component that the deriver holds, not Paths.
      entry = valueAtPointer(document, pointerTokens(cleanRef(entry.$ref)));
    }
    return true;
  }

  /** Converts a selector's zod schema, keeping the components it names. */
  async #evalSelector(selector: Selector, operation: string) {
    const site =
      selector.kind === 'field'
        ? `${operation} ${selector.source} field ${selector.name}`
        : `${operation} body`;
    let evaluated: {
      optional: boolean;
      schema: SchemaObject;
      components: Record<string, SchemaObject>;
    };
    try {
      evaluated = await this.#evaluator.evaluate(
        selector.against,
        await Promise.all(
          selector.imports.map(async (binding) => ({
            import: binding.import,
            from: await this.#evaluator.resolve(
              binding.specifier,
              binding.referrer,
            ),
            ...(binding.property === undefined
              ? {}
              : { property: binding.property }),
          })),
        ),
      );
    } catch (error) {
      if (!Error.isError(error)) {
        throw error;
      }
      throw new Error(`${site}: ${error.message}`, { cause: error });
    }
    for (const [id, component] of Object.entries(evaluated.components)) {
      const existing = this.#components.get(id);
      if (existing && JSON.stringify(existing) !== JSON.stringify(component)) {
        throw new Error(
          `${site}: two different schemas share the id "${id}"; give each its own .meta({ id }).`,
        );
      }
      this.#components.set(id, component);
    }
    return evaluated;
  }

  async #selectosToParameters(selectors: Selector[], operation: string) {
    const parameters: ParameterObject[] = [];
    const bodyFields: Record<string, RequestBody> = {};
    let wholeBody: RequestBody | undefined;
    for (const selector of selectors) {
      const { optional, schema } = await this.#evalSelector(
        selector,
        operation,
      );
      if (selector.kind === 'body') {
        if (wholeBody) {
          throw new Error(
            `${operation} reads payload.body(against) more than once.`,
          );
        }
        wholeBody = { required: !optional, schema };
        continue;
      }
      if (selector.source === 'body') {
        bodyFields[selector.name] = {
          required: !optional,
          schema,
        };
        continue;
      }
      const parameter: ParameterObject = {
        in: semanticSourceToOpenAPI[selector.source],
        name: selector.name,
        required: !optional,
        schema,
      };
      parameters.push(parameter);
    }
    if (wholeBody && Object.keys(bodyFields).length > 0) {
      throw new Error(
        `${operation} reads both payload.body(against) and body fields; read one or the other.`,
      );
    }
    return { parameters, body: wholeBody ?? fieldsBody(bodyFields) };
  }

  getTags(): string[] {
    const tags = new Set<string>();

    for (const operation of this.#operations) {
      if (operation.info.tags) {
        for (const tag of operation.info.tags) {
          tags.add(tag);
        }
      }
    }

    return Array.from(tags);
  }

  /** The shared response schemas and every zod schema named with `.meta({ id })`; read it after {@link getPaths}, which converts them. */
  getSharedSchemas(): Record<string, SchemaObject> {
    return {
      ...Object.fromEntries(this.#sharedResponses),
      ...Object.fromEntries(this.#components),
    };
  }

  async getPaths(): Promise<PathsObject> {
    const operations: PathsObject = {};

    for (const operation of this.#operations) {
      const { path, method, selectors } = operation;
      const { parameters, body } = await this.#selectosToParameters(
        selectors,
        `${method.toUpperCase()} ${path}`,
      );

      const { info } = operation;
      const operationObject: OperationObject = {
        operationId: operation.name,
        parameters,
        ...(info.tags === undefined ? {} : { tags: info.tags }),
        ...(isEmpty(info.description) ? {} : { description: info.description }),
        ...(isEmpty(info.summary) ? {} : { summary: info.summary }),
        ...(info.security === undefined ? {} : { security: info.security }),
        ...(isEmpty(info.tool)
          ? {}
          : {
              'x-tool': {
                name: info.tool,
                ...(isEmpty(info.toolDescription)
                  ? {}
                  : { description: info.toolDescription }),
              },
            }),
        ...(body
          ? {
              requestBody: {
                required: body.required,
                content: {
                  [isEmpty(operation.contentType)
                    ? 'application/json'
                    : operation.contentType]: { schema: body.schema },
                },
              },
            }
          : {}),
        ...(Object.keys(operation.responses).length === 0
          ? {}
          : { responses: operation.responses }),
      };
      operations[path] ??= {};
      operations[path][method] = operationObject;
    }
    return operations;
  }

  /**
   * Converts Express/Node.js style path parameters (/path/:param) to OpenAPI style (/path/{param})
   */
  #tunePath(path: string): string {
    return path.replace(/:([^/]+)/g, '{$1}');
  }
}

/** The JSON Schema of a type that TypeScript or JSON Schema names. */
function namedSchema(name: string | undefined): SchemaObject {
  // JSON Schema has no type 'any'; the empty schema accepts any value, and it is
  // the schema OpenAPI 3.2 gives a raw binary body.
  if (name === undefined || name === 'any') {
    return {};
  }
  if (name.startsWith('#')) {
    return { $ref: name };
  }
  // Not always a JSON Schema type: the deriver warns about a type it has no
  // form for, such as a symbol, and keeps TypeScript's name for it.
  const schema: Record<string, string> = { type: name };
  return schema;
}

function propertiesSchema(properties: DerivedProps): SchemaObject {
  const schemas: Record<string, SchemaObject> = {};
  const required: string[] = [];
  for (const [key, value] of Object.entries(sortObjectKeys(properties))) {
    schemas[key] = toSchema(value);
    if (value === null || !isType(value) || !value.optional) {
      required.push(key);
    }
  }
  return {
    type: 'object',
    properties: schemas,
    required: sortArray(required),
    additionalProperties: false,
  };
}

export function toSchema(data: ResponseBody | undefined): SchemaObject {
  if (data === null || data === undefined) {
    return {};
  }
  if (!isType(data)) {
    return propertiesSchema(data);
  }
  switch (data.kind) {
    case 'schema':
      return structuredClone(data[$types][0]);
    case 'date':
      return { type: 'string', format: 'date-time' };
    case 'never':
      return { not: {} };
    case 'literal':
      return { enum: [data.value], type: data[$types][0] };
    case 'object':
      return propertiesSchema(data[$types][0]);
    case 'record':
      return {
        type: 'object',
        additionalProperties: toSchema(data[$types][0]),
      };
    case 'array': {
      const [item] = data[$types];
      return {
        type: 'array',
        items: item === 'any' ? {} : toSchema(item),
      };
    }
    case 'union': {
      const schemas = new Map<string, SchemaObject>();
      for (const member of data[$types]) {
        const schema = toSchema(member);
        schemas.set(JSON.stringify(schema), schema);
      }
      const [only, ...others] = schemas.values();
      return only !== undefined && others.length === 0
        ? only
        : { anyOf: [...schemas.values()] };
    }
    case 'intersection': {
      // An empty object (the `& {}` autocomplete-trick wrapper) adds no
      // constraint, so `(string & {})` emits as plain `{type:'string'}`.
      const [first, ...others] = data[$types].filter(
        (member) =>
          member.kind !== 'object' || Object.keys(member[$types][0]).length > 0,
      );
      return others.length === 0
        ? toSchema(first)
        : { allOf: [first, ...others].map((member) => toSchema(member)) };
    }
    default:
      return namedSchema(data[$types][0]);
  }
}

export function isHttpMethod(name: string): name is Method {
  return ['get', 'post', 'put', 'delete', 'patch'].includes(name);
}
