import { join } from 'node:path';

import {
  type IR,
  forEachOperation,
  inputEndpoint,
  operationInputs,
} from '@sdk-it/spec';

import { type SharedZod, ZodEmitter } from './emitters/zod.ts';
import { groupIdentifier } from './group-identifier.ts';
import { inputSchemaName } from './input-schema-name.ts';
import type { ModelNamer } from './model-name.ts';
import { moduleFileName } from './module-file.ts';
import {
  type References,
  fileReferences,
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
  endpointRefs: References;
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

export function generateCode(config: {
  /**
   * No support for jsdoc in vscode
   * @issue https://github.com/microsoft/TypeScript/issues/38106
   */
  spec: IR;
  makeImport: (module: string) => string;
  modelName: ModelNamer;
}): {
  groups: Record<string, Operation[]>;
  commonZod: Map<string, SharedZod>;
  endpoints: Record<string, string>;
} {
  const { groups, commonZod, endpoints } = operationFragments({
    spec: config.spec,
    modelName: config.modelName,
    zodRefs: inputFileReferences,
    endpointRefs: fileReferences('outputs'),
  });
  const allSchemas = Object.keys(endpoints).map((it) => ({
    import: `import ${groupIdentifier(it)} from './${config.makeImport(moduleFileName(it))}';`,
    use: `  ...${groupIdentifier(it)}`,
    type: `typeof ${groupIdentifier(it)}`,
  }));

  return {
    groups,
    commonZod,
    endpoints: {
      [`${join('api', 'schemas.ts')}`]:
        `${allSchemas.map((it) => it.import).join('\n')}

const __schemas: ${allSchemas.map((it) => it.type).join(' & ') || '{}'} = {\n${allSchemas.map((it) => it.use).join(',\n')}\n};
export default __schemas;

`.trim(),
      ...Object.fromEntries(
        Object.entries(endpoints).flatMap(([name, routes]) => {
          const operations = endpointTable(routes);
          return [
            [
              join('api', `${moduleFileName(name)}.ts`),
              `${[
                `import { z } from 'zod';`,
                `import * as http from '${config.makeImport('../http/response')}';`,
                ...(operations.includes('outputs.')
                  ? [
                      `import * as outputs from '${config.makeImport('../outputs/index')}';`,
                    ]
                  : []),
                `import { toRequest, json, urlencoded, formdata, text, binary, empty, type HeadersInit } from '${config.makeImport('../http/request')}';`,
                `import { chunked, buffered, bodyless } from "${config.makeImport('../http/parse-response')}";`,
                `import { sse, type SSEListener } from "${config.makeImport('../http/sse')}";`,
                `import * as ${groupIdentifier(name)} from '../inputs/${config.makeImport(moduleFileName(name))}';`,
                `import { createHeadersInterceptor, type Interceptor } from '${config.makeImport('../http/interceptors')}';`,
                `import { Dispatcher, fetchType, type InstanceType } from '${config.makeImport('../http/dispatcher')}';`,
              ].join('\n')}\n${operations}\nexport default __routes;`,
            ],
          ];
        }),
      ),
    },
  };
}
