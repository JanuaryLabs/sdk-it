import { join } from 'node:path';

import {
  type IR,
  forEachOperation,
  inputEndpoint,
  operationInputs,
} from '@sdk-it/spec';

import { type SharedZod, ZodEmitter } from './emitters/zod.ts';
import type { GroupNamer } from './group-identifier.ts';
import { type MakeImportFn } from './import-utilities.ts';
import { inputSchemaName } from './input-schema-name.ts';
import type { ModelNamer } from './model-name.ts';
import { moduleFileName } from './module-file.ts';
import {
  type EndpointReferences,
  type References,
  endpointFileReferences,
  inputFileReferences,
} from './references.ts';
import {
  type EndpointRoute,
  type Operation,
  type Spec,
  endpointTable,
  toEndpoint,
} from './sdk.ts';

/**
 * A spec's operations as code: per group, its routes (with their input
 * schemas) and endpoint entries, and the shared zod schemas the inputs
 * reference, each after the ones it uses.
 */
export function operationFragments(config: {
  spec: IR;
  modelName: ModelNamer;
  /** How shared zod schemas name model types. */
  zodRefs: References;
  /** How endpoint entries name what they use. */
  endpointRefs: EndpointReferences;
}): {
  groups: Record<string, Operation[]>;
  commonZod: Map<string, SharedZod>;
  endpoints: Record<string, EndpointRoute[]>;
} {
  const commonZod = new Map<string, SharedZod>();
  const zodDeserialzer = new ZodEmitter(
    config.spec,
    config.modelName,
    config.zodRefs,
    (model, schema) => {
      commonZod.set(model, schema);
    },
  );

  const groups: Spec['operations'] = {};
  const endpoints: Record<string, EndpointRoute[]> = {};

  forEachOperation(config.spec, (entry, operation) => {
    const group = (groups[entry.tag] ??= []);
    const tagEndpoints = (endpoints[entry.tag] ??= []);
    const endpoint = `${entry.method.toUpperCase()} ${entry.path}`;
    const route: Operation = {
      method: entry.method,
      path: entry.path,
      operationId: operation.operationId,
      inputs: operationInputs(config.spec, operation).map((input) => ({
        endpoint: inputEndpoint(endpoint, input),
        schemaName: inputSchemaName(operation.operationId, input),
        ...zodDeserialzer.emit(input.schema, true),
        input,
      })),
    };
    tagEndpoints.push(
      ...toEndpoint(
        entry.tag,
        operation,
        route,
        config.modelName,
        config.endpointRefs,
      ),
    );
    group.push(route);
  });
  return { groups, commonZod, endpoints };
}

/** The file name of the routes of `group` in api/, where schemas.ts is the table of every group. */
function routeFileName(group: string) {
  const file = moduleFileName(group);
  return file === 'schemas' ? 'schemas-' : file;
}

/** The import statements of an api/<group>.ts, besides the one of its group's inputs. */
export function routeImports(makeImport: MakeImportFn): {
  zod: string;
  http: string;
  outputs: string;
  request: string;
  parse: string;
  sse: string;
  interceptors: string;
  dispatcher: string;
} {
  return {
    zod: `import { z } from 'zod';`,
    http: `import * as http from '${makeImport('../http/response')}';`,
    outputs: `import * as outputs from '${makeImport('../outputs/index')}';`,
    request: `import { toRequest, json, urlencoded, formdata, text, binary, empty, type HeadersInit } from '${makeImport('../http/request')}';`,
    parse: `import { chunked, buffered, bodyless } from "${makeImport('../http/parse-response')}";`,
    sse: `import { sse, type SSEListener } from "${makeImport('../http/sse')}";`,
    interceptors: `import { createHeadersInterceptor, type Interceptor } from '${makeImport('../http/interceptors')}';`,
    dispatcher: `import { Dispatcher, fetchType, type InstanceType } from '${makeImport('../http/dispatcher')}';`,
  };
}

export function generateCode(config: {
  /**
   * No support for jsdoc in vscode
   * @issue https://github.com/microsoft/TypeScript/issues/38106
   */
  spec: IR;
  makeImport: MakeImportFn;
  modelName: ModelNamer;
  groupName: GroupNamer;
}): {
  groups: Record<string, Operation[]>;
  commonZod: Map<string, SharedZod>;
  endpoints: Record<string, string>;
} {
  const { makeImport, groupName } = config;
  const { groups, commonZod, endpoints } = operationFragments({
    spec: config.spec,
    modelName: config.modelName,
    zodRefs: inputFileReferences,
    endpointRefs: endpointFileReferences(groupName),
  });
  const allSchemas = Object.keys(endpoints).map((it) => ({
    import: `import ${groupName(it)} from './${makeImport(routeFileName(it))}';`,
    use: `  ...${groupName(it)}`,
    type: `typeof ${groupName(it)}`,
  }));
  const imports = routeImports(makeImport);

  return {
    groups,
    commonZod,
    endpoints: {
      [join('api', 'schemas.ts')]:
        `${allSchemas.map((it) => it.import).join('\n')}

const __schemas: ${allSchemas.map((it) => it.type).join(' & ') || '{}'} = {\n${allSchemas.map((it) => it.use).join(',\n')}\n};
export default __schemas;

`.trim(),
      ...Object.fromEntries(
        Object.entries(endpoints).flatMap(([name, routes]) => {
          const operations = endpointTable(routes);
          return [
            [
              join('api', `${routeFileName(name)}.ts`),
              `${[
                imports.zod,
                imports.http,
                ...(operations.includes('outputs.') ? [imports.outputs] : []),
                imports.request,
                imports.parse,
                imports.sse,
                `import * as ${groupName(name)} from '../inputs/${makeImport(moduleFileName(name))}';`,
                imports.interceptors,
                imports.dispatcher,
              ].join('\n')}\n${operations}\nexport default __routes;`,
            ],
          ];
        }),
      ),
    },
  };
}
