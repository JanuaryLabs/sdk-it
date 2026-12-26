import type {
  RequestBodyObject,
  ResponseObject,
  SchemaObject,
} from 'openapi3-ts/oas31';

import { followRef, isRef } from '@sdk-it/core/ref.js';

import { isSuccessStatusCode } from '../is.ts';
import { isBlank } from '../json.ts';
import type {
  IR,
  OperationPagination,
  TunedOperationObject,
} from '../types.ts';
import { guessPagination } from './guess-pagination.ts';
import { getNextCursorName } from './pagination-result.ts';

export function toPagination(
  spec: IR,
  tunedOperation: TunedOperationObject,
): OperationPagination | undefined {
  const configured = tunedOperation['x-pagination'];
  if (
    configured &&
    (configured.type !== 'cursor' || !isBlank(configured.nextCursor))
  ) {
    return configured;
  }
  const successResponse = Object.entries(tunedOperation.responses).find(
    ([status]) =>
      configured
        ? Number(status) === configured.statusCode
        : isSuccessStatusCode(status) && Number.isInteger(Number(status)),
  );
  const statusCode = successResponse ? Number(successResponse[0]) : undefined;
  const schema = successResponse
    ? getResponseContentSchema(spec, successResponse[1], 'application/json')
    : undefined;
  const body = getRequestContentSchema(
    spec,
    tunedOperation.requestBody,
    'application/json',
  );
  const pagination =
    configured ?? guessPagination(tunedOperation, body, schema);
  // An author can write `x-pagination: false`, which turns the guess off too.
  if (
    !isBlank(pagination) &&
    pagination.type !== 'none' &&
    schema &&
    statusCode !== undefined
  ) {
    if (pagination.type === 'cursor') {
      const nextCursor = getNextCursorName(schema, spec);
      return {
        ...pagination,
        statusCode,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      };
    }
    const start = startOf(
      spec,
      tunedOperation,
      body,
      pagination.type === 'offset'
        ? pagination.offsetParamName
        : pagination.pageNumberParamName,
    );
    return {
      ...pagination,
      statusCode,
      ...(start === undefined ? {} : { start }),
    };
  }
  return configured;
}

/** The default the spec gives the parameter that positions the first page, a query parameter or a JSON body property. */
function startOf(
  spec: IR,
  operation: TunedOperationObject,
  body: SchemaObject | undefined,
  name: string,
) {
  const schema =
    operation.parameters.find((parameter) => parameter.name === name)?.schema ??
    body?.properties?.[name];
  const resolved = isRef(schema) ? followRef(spec, schema.$ref) : schema;
  return typeof resolved?.default === 'number' ? resolved.default : undefined;
}

function getResponseContentSchema(
  spec: IR,
  response: ResponseObject,
  type: string,
) {
  const content = response.content;
  if (!content) {
    return undefined;
  }
  for (const [contentType, { schema }] of Object.entries(content)) {
    if (contentType.toLowerCase() === type.toLowerCase()) {
      return isRef(schema) ? followRef(spec, schema.$ref) : schema;
    }
  }
  return undefined;
}

function getRequestContentSchema(
  spec: IR,
  requestBody: RequestBodyObject,
  type: string,
) {
  for (const [contentType, { schema }] of Object.entries(requestBody.content)) {
    if (contentType.toLowerCase() === type.toLowerCase()) {
      return isRef(schema) ? followRef(spec, schema.$ref) : schema;
    }
  }
  return undefined;
}
