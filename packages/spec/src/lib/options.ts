import type { OperationObject } from 'openapi3-ts/oas31';

import {
  type OpenAPIDocument,
  type OpenAPISecuritySchemeObject,
  camelcase,
  resolveRef,
} from '@sdk-it/core';

import { isBlank } from './json.ts';
import type { ProcessingDiagnostic } from './processing.ts';
import { determineGenericTag, sanitizeTag } from './tag.ts';
import type { ProcessingDocument } from './types.ts';

export interface GenerateSdkConfig {
  spec: OpenAPIDocument;
  responses?: ResponsesConfig;
  pagination?: PaginationConfig | false;
  operationId?: (
    operation: OperationObject,
    path: string,
    method: string,
  ) => string;
  tag?: (operation: OperationObject, path: string) => string;
  signal?: AbortSignal;
  onDiagnostic?: (diagnostic: ProcessingDiagnostic) => void;
}
export interface ResponsesConfig {
  flattenErrorResponses?: boolean;
}

export type PaginationConfig = {
  guess?: boolean;
};
export function cleanOperationId(operationId: string): string {
  return camelcase(operationId.split('#').at(-1) ?? '');
}

export const defaults: Partial<GenerateSdkConfig> &
  Required<Pick<GenerateSdkConfig, 'operationId' | 'tag'>> = {
  operationId: (operation, path, method) => {
    if (!isBlank(operation.operationId)) {
      return cleanOperationId(operation.operationId);
    }

    return camelcase(
      [method, ...path.replace(/[\\/{}]/g, ' ').split(' ')]
        .filter(Boolean)
        .join(' ')
        .trim(),
    );
  },
  tag: (operation, path) => {
    const tag = operation.tags?.[0];
    return isBlank(tag)
      ? determineGenericTag(path, operation)
      : sanitizeTag(tag);
  },
};

export function coeraceConfig(config: GenerateSdkConfig): {
  pagination: { guess: boolean; enabled: boolean };
  responses: ResponsesConfig;
  docs: { entries: unknown; sdks: unknown };
  spec: ProcessingDocument;
  operationId: (
    operation: OperationObject,
    path: string,
    method: string,
  ) => string;
  tag: (operation: OperationObject, path: string) => string;
} {
  const spec: ProcessingDocument = {
    ...config.spec,
    components: {
      ...config.spec.components,
      schemas: config.spec.components?.schemas ?? {},
      securitySchemes: Object.fromEntries(
        Object.entries(config.spec.components?.securitySchemes ?? {}).map(
          ([name, schema]) => [
            name,
            resolveRef<OpenAPISecuritySchemeObject>(config.spec, schema),
          ],
        ),
      ),
    },
    paths: config.spec.paths ?? {},
    'x-docs': [],
    'x-sdks': [],
    servers: config.spec.servers ?? [],
    tags: config.spec.tags ?? [],
  };

  return {
    pagination: coercePaginationConfig(config.pagination),
    responses: config.responses ?? {},
    // Authored `x-docs` / `x-sdks` change shape during processing, so they are
    // handed to the overview plugin as raw input instead of living on the IR.
    docs: {
      entries: config.spec['x-docs'],
      sdks: config.spec['x-sdks'],
    },
    spec,
    operationId: config.operationId ?? defaults.operationId,
    tag: config.tag ?? defaults.tag,
  };
}

export function coercePaginationConfig(
  options: PaginationConfig | undefined | false,
): { guess: boolean; enabled: boolean } {
  if (options === undefined) {
    return {
      guess: true,
      enabled: true,
    };
  }
  if (options === false) {
    return {
      enabled: false,
      guess: false,
    };
  }
  // If options is true, we assume pagination is enabled with guessing
  return {
    guess: options.guess ?? true,
    enabled: true,
  };
}
