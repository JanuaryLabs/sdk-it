import type {
  MediaTypeObject,
  OperationObject,
  ReferenceObject,
  ResponseObject,
} from 'openapi3-ts/oas31';

import { isRef, parseRef, resolveRef } from '@sdk-it/core/ref.js';
import { isEmpty, pascalcase } from '@sdk-it/core/utils.js';

import { findUniqueSchemaName } from '../find-unique-schema-name.ts';
import { iterateOperations } from '../for-each-operation.ts';
import {
  isBinaryContentType,
  isSseContentType,
  isStreamingContentType,
  isSuccessStatusCode,
  isTextContentType,
  parseJsonContentType,
} from '../is.ts';
import { isBlank } from '../json.ts';
import type { ResponsesConfig } from '../options.ts';
import type { DocumentPlugin } from '../processing.ts';
import type { ProcessingDocument, ResponseBody } from '../types.ts';

function normalizeOperationResponses(
  spec: ProcessingDocument,
  operationId: string,
  operation: OperationObject,
  responsesConfig?: ResponsesConfig,
) {
  operation.responses ??= {};
  const declared: Record<string, ResponseObject | ReferenceObject> =
    operation.responses;
  const responses: Record<string, ResponseObject> = {};
  let foundSuccessResponse = false;
  for (const [status, response] of Object.entries(declared)) {
    responses[status] = structuredClone(
      resolveRef<ResponseObject>(spec, response),
    );

    if (status !== 'default' && isSuccessStatusCode(status)) {
      foundSuccessResponse = true;
    }
  }

  if (!foundSuccessResponse) {
    responses['200'] = {
      description: 'OK',
      content: {
        'application/json': {
          schema: {},
        },
      },
    };
  }
  // Operations that a YAML alias gives one Responses Object keep sharing it.
  for (const [status, response] of Object.entries(responses)) {
    declared[status] = response;
  }

  for (const [status, response] of Object.entries(responses)) {
    const statusCode = +status;
    response.content ??= {};
    response['x-body'] = responseBody(response);

    if (
      !responsesConfig?.flattenErrorResponses &&
      !isSuccessStatusCode(status)
    ) {
      continue;
    }

    let responseName: string | undefined;
    for (const [contentType, mediaType] of Object.entries(response.content)) {
      const body = mediaBody(contentType, response.headers);
      if (body === 'text' && !describesString(spec, mediaType.schema)) {
        // Clients read a text body as a string, so its output is a string
        // unless its schema already describes one.
        mediaType.schema = { type: 'string' };
      }
      if (isRef(mediaType.schema)) {
        const { model } = parseRef(mediaType.schema.$ref);
        const component = spec.components.schemas[model];
        if (!component) {
          throw new Error(
            `${mediaType.schema.$ref} names no schema in components.schemas.`,
          );
        }
        Object.assign(component, {
          'x-responsebody': true,
        });
        responseName ??= model;
        continue;
      }
      const outputName =
        statusCode !== 200
          ? findUniqueSchemaName(spec, `${pascalcase(operationId)}${status}`, [
              'output',
              'payload',
              'result',
            ])
          : findUniqueSchemaName(spec, operationId, [
              'output',
              'payload',
              'result',
            ]);
      responseName ??= outputName;

      if (body === 'json') {
        if (isEmpty(mediaType.schema)) {
          spec.components.schemas[outputName] = {
            type: 'object',
            additionalProperties: true,
          };
        }
      } else if (body === 'binary' && isEmpty(mediaType.schema)) {
        mediaType.schema = { type: 'string', format: 'binary' };
      }

      spec.components.schemas[outputName] = {
        ...spec.components.schemas[outputName],
        ...mediaType.schema,
        'x-responsebody': true,
        'x-response-group': operationId,
      };
      mediaType.schema = {
        $ref: `#/components/schemas/${outputName}`,
      };
    }
    if (responseName !== undefined) {
      response['x-response-name'] = responseName;
    }
  }

  return declared;
}

function responseBody(response: ResponseObject): ResponseBody {
  if (isEmpty(response.content)) {
    return 'empty';
  }
  if (hasHeader(response.headers, 'Transfer-Encoding')) {
    return 'stream';
  }
  for (const contentType of Object.keys(response.content)) {
    const body = mediaBody(contentType, response.headers);
    if (body) {
      return body;
    }
  }
  return 'stream';
}

function mediaBody(
  contentType: string,
  headers: ResponseObject['headers'],
): ResponseBody | undefined {
  const isOctetStream = isStreamingContentType(
    normalizeContentType(contentType),
  );
  if (isOctetStream && !hasHeader(headers, 'Content-Disposition')) {
    return 'stream';
  }
  if (isOctetStream || isBinaryContentType(contentType)) {
    return 'binary';
  }
  if (parseJsonContentType(contentType)) {
    return 'json';
  }
  if (isSseContentType(contentType)) {
    return 'sse';
  }
  if (isTextContentType(contentType)) {
    return 'text';
  }
  return undefined;
}

function normalizeContentType(contentType: string) {
  return contentType.replace(/;.*$/s, '').trim().toLowerCase();
}

function hasHeader(headers: ResponseObject['headers'], name: string) {
  if (!headers) {
    return false;
  }
  const target = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === target);
}

export function normalizeResponses(): DocumentPlugin {
  return {
    name: 'normalize-responses',
    process({ spec, options, report }) {
      for (const { entry, operation } of iterateOperations(spec)) {
        if (isBlank(operation.operationId)) {
          throw new Error(
            `Cannot normalize responses before assigning an operation ID for ${entry.method.toUpperCase()} ${entry.path}`,
          );
        }
        const hadSuccessResponse = Object.keys(operation.responses ?? {}).some(
          isSuccessStatusCode,
        );
        operation.responses = normalizeOperationResponses(
          spec,
          operation.operationId,
          operation,
          options.responses,
        );
        if (!hadSuccessResponse) {
          report({
            severity: 'warning',
            code: 'success-response-added',
            message: 'Added a default 200 success response',
            path: `${entry.method.toUpperCase()} ${entry.path}`,
          });
        }
      }
    },
  };
}

function describesString(
  spec: ProcessingDocument,
  schema: MediaTypeObject['schema'],
) {
  return schema !== undefined && resolveRef(spec, schema).type === 'string';
}
