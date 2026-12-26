import { camelcase } from 'stringcase';

import { type OpenAPISecuritySchemeObject, isEmpty } from '@sdk-it/core';
import {
  type OperationInput,
  type OperationPagination,
  type ResponseBody,
  type TunedOperationObject,
  type TunedResponseObject,
  inputName,
  statusRange,
} from '@sdk-it/spec';

import { stringLiteral } from './emitters/literal.ts';
import { type MakeImportFn } from './import-utilities.ts';
import type { ModelNamer } from './model-name.ts';
import type { EndpointReferences, References } from './references.ts';
import statusMap from './status-map.ts';

export interface Spec {
  name: string;
  securitySchemes: Record<string, OpenAPISecuritySchemeObject>;
  servers: string[];
  operations: Record<string, Operation[]>;
  makeImport: MakeImportFn;
}

/** One way a client sends an operation: the key it is exposed under and the input it takes. */
export interface OperationRoute {
  endpoint: string;
  /** The name the `inputs` module exports the input schema under. */
  schemaName: string;
  /** The input schema as zod source. */
  zod: string;
  /** The names of the shared schemas `zod` references. */
  references: ReadonlySet<string>;
  input: OperationInput;
}

export interface Operation {
  method: string;
  path: string;
  operationId: string;
  /** The preferred input first, then its variants. */
  inputs: OperationRoute[];
}

/** One entry of an endpoint table: a route const and the key the table lists it under. */
export interface EndpointRoute {
  /** The key: `GET /pets`, or `formdata POST /pets` for a variant. */
  endpoint: string;
  /** The key as code, marked with where the document declares the operation. */
  locatedKey: string;
  /** The const that holds the route: `__listPetsRoute`. */
  name: string;
  /** The route object as code. */
  value: string;
}

/** The parameters of a route's methods: beside them a type cannot name an import of the same name. */
export const routeParameters: readonly string[] = [
  'input',
  'baseUrl',
  'options',
];

export function toEndpoint(
  group: string,
  specOperation: TunedOperationObject,
  operation: Operation,
  modelName: ModelNamer,
  refs: EndpointReferences,
): EndpointRoute[] {
  const routes: EndpointRoute[] = [];
  const outputs = Object.entries(specOperation.responses).map(
    ([status, response]) => toHttpOutput(status, response, modelName, refs),
  );

  for (const route of operation.inputs) {
    const schemaRef = refs.input(group, route.schemaName);
    routes.push({
      endpoint: route.endpoint,
      locatedKey: refs.located(JSON.stringify(route.endpoint), [
        'paths',
        operation.path,
        operation.method,
      ]),
      name: `__${camelcase(`${inputName(operation.operationId, route.input)} route`)}`,
      value: `{
          security: ${JSON.stringify(specOperation.security)} as readonly ${refs.global('Record')}<string, readonly string[]>[],
          schema: ${schemaRef},
          output:[${outputs.join(',')}],
          toRequest(input: z.input<typeof ${schemaRef}>, baseUrl: string) {
           return ${refs.runtime('toRequest')}('${operation.method.toUpperCase()}', ${stringLiteral(operation.path)}, ${refs.runtime(route.input.encoding)}(input, {
              contentType: ${JSON.stringify(route.input.contentType)},
              inputHeaders: [${quoted(route.input.header)}],
              inputQuery: [${quoted(route.input.query)}],
              inputBody: [${quoted(route.input.body)}],
              inputParams: [${quoted(route.input.path)}],
            }), baseUrl);},
         async dispatch(input: z.output<typeof ${schemaRef}>,options: {
            signal?: ${refs.global('AbortSignal')};
            interceptors: ${refs.runtime('Interceptor')}[];
            fetch: z.infer<typeof ${refs.runtime('fetchType')}>;
            baseUrl: string;
          })${normalOperation(specOperation['x-pagination'], refs)}`,
    });
  }
  return routes;
}

/**
 * The endpoint table `__routes`: each route a const of its own, and the table
 * typed by their names, so a declaration file names each route's type instead
 * of writing out one type of every route, which TypeScript refuses past a
 * length (TS7056) for a large spec.
 */
export function endpointTable(routes: readonly EndpointRoute[]): string {
  return [
    ...routes.map((route) => `const ${route.name} = ${route.value};`),
    `const __routes: {
${routes.map((route) => `  ${route.locatedKey}: typeof ${route.name};`).join('\n')}
} = {
${routes.map((route) => `  ${JSON.stringify(route.endpoint)}: ${route.name},`).join('\n')}
};`,
  ].join('\n');
}

function normalOperation(
  pagination: OperationPagination | undefined,
  refs: References,
) {
  return `{
            const dispatcher = new ${refs.runtime('Dispatcher')}(options.interceptors, options.fetch);
            return dispatcher.send(this.toRequest(input, options.baseUrl), this.output, options?.signal);
            },${pagination ? `\n          pagination: ${JSON.stringify(runtimePagination(pagination))} as const,` : ''}
          }`;
}

/**
 * The fields of an operation's pagination that @sdk-it/runtime's Page reads.
 * `JSON.stringify` omits the optional ones that are undefined.
 */
function runtimePagination(pagination: OperationPagination) {
  const { items, hasMore, statusCode } = pagination;
  switch (pagination.type) {
    case 'offset':
      return {
        type: pagination.type,
        offsetParamName: pagination.offsetParamName,
        limitParamName: pagination.limitParamName,
        items,
        hasMore,
        statusCode,
        start: pagination.start,
      };
    case 'page':
      return {
        type: pagination.type,
        pageNumberParamName: pagination.pageNumberParamName,
        pageSizeParamName: pagination.pageSizeParamName,
        items,
        hasMore,
        statusCode,
        start: pagination.start,
      };
    case 'cursor':
      return {
        type: pagination.type,
        cursorParamName: pagination.cursorParamName,
        items,
        hasMore,
        statusCode,
        nextCursor: pagination.nextCursor,
      };
  }
}

/** The runtime parser call that reads each body kind. */
function bodyParser(body: ResponseBody, refs: References) {
  switch (body) {
    case 'json':
    case 'text':
    case 'binary':
      return `${refs.runtime('buffered')}(${JSON.stringify(body)})`;
    case 'empty':
      return refs.runtime('bodyless');
    case 'stream':
      return refs.runtime('chunked');
    case 'sse':
      return refs.runtime('sse');
  }
}

export function toHttpOutput(
  status: string,
  response: TunedResponseObject,
  modelName: ModelNamer,
  refs: References,
): string {
  if (status === '204') {
    return refs.status('NoContent');
  }
  const data = dataType(status, response, modelName, refs);
  const parser = bodyParser(response['x-body'], refs);
  const range = statusRange(status);
  if (range) {
    const type = refs.status(range === '2XX' ? 'APIResponse' : 'APIError');
    return `{type: ${type}<${data}, ${refs.status('RangeStatus')}<'${range}'>>, parser: ${parser}, range: '${range}' as const}`;
  }
  const type = refs.status(statusMap.get(status) ?? 'APIResponse');
  return `{type: ${type}<${data}>, parser: ${parser}}`;
}

function dataType(
  status: string,
  response: TunedResponseObject,
  modelName: ModelNamer,
  refs: References,
) {
  switch (response['x-body']) {
    case 'empty':
      return 'null';
    case 'stream':
      return refs.global('ReadableStream');
    case 'sse':
      return refs.runtime('SSEListener');
    default:
      return refs.model(modelName(outputName(status, response)));
  }
}

function outputName(status: string, response: TunedResponseObject) {
  const name = response['x-response-name'];
  if (isEmpty(name)) {
    throw new Error(
      `Response ${status} has a ${response['x-body']} body but no output name; generate with responses.flattenErrorResponses so every response is normalized`,
    );
  }
  return name;
}

function quoted(names: readonly string[]) {
  return names.map((name) => JSON.stringify(name)).join(',');
}
