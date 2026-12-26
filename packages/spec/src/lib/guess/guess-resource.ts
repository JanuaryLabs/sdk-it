import type { OperationObject } from 'openapi3-ts/oas31';
import { camelcase } from 'stringcase';

import { type Method } from '@sdk-it/core/paths.js';

import { isBlank } from '../json.ts';
import { cleanOperationId } from '../options.ts';

const HTTP_METHOD_ACTIONS = {
  get: { single: 'get', collection: 'list' },
  post: { single: 'create', collection: 'create' },
  put: { single: 'replace', collection: 'replaceAll' },
  patch: { single: 'update', collection: 'updateMany' },
  delete: { single: 'delete', collection: 'deleteMany' },
  head: { single: 'exists', collection: 'checkList' },
  options: { single: 'options', collection: 'optionsList' },
  trace: { single: 'trace', collection: 'traceList' },
  connect: { single: 'connect', collection: 'connectList' },
} as const;

function extractResourceInfo(path: string): {
  resourceName: string;
  isSingleResource: boolean;
  group: string;
} {
  const pathSegments = path.split('/').filter(Boolean);

  const lastSegment = pathSegments.at(-1);

  if (lastSegment === undefined) {
    return {
      resourceName: 'root',
      isSingleResource: false,
      group: 'root',
    };
  }

  const isSingleResource =
    lastSegment.startsWith('{') && lastSegment.endsWith('}');

  // For single resources, use the parent resource name
  // For collections, use the last segment
  let resourceName: string;
  let resourceHierarchy: string[];

  if (isSingleResource) {
    // Single resource: /users/{id} -> "users"
    const parentSegment = pathSegments[pathSegments.length - 2];
    resourceName = parentSegment ?? 'item';
    resourceHierarchy = pathSegments
      .filter((segment) => !segment.startsWith('{'))
      .map((segment) => segment.replace(/[{}]/g, ''));
  } else {
    // Collection: /users or /users/active -> "users" or "usersActive"
    resourceName = lastSegment;
    resourceHierarchy = pathSegments
      .filter((segment) => !segment.startsWith('{'))
      .map((segment) => segment.replace(/[{}]/g, ''));
  }

  // Clean and normalize resource name
  const cleanResourceName = resourceName
    .replace(/[{}]/g, '')
    .replace(/[-_]/g, ' ')
    .replace(/[^a-z0-9\s]/gi, '');

  // Generate a hierarchy-based group name for better conflict avoidance
  const hierarchicalName =
    resourceHierarchy.length > 1
      ? resourceHierarchy.join(' ')
      : cleanResourceName;

  return {
    resourceName: cleanResourceName || 'resource',
    isSingleResource,
    group: hierarchicalName,
  };
}

function guessOperationName(
  method: Method,
  { isSingleResource, group }: ReturnType<typeof extractResourceInfo>,
): { name: string; group: string } {
  const methodAction = HTTP_METHOD_ACTIONS[method];
  const actionName = isSingleResource
    ? methodAction.single
    : methodAction.collection;

  return {
    name: camelcase(actionName),
    group: camelcase(group),
  };
}

export function toResource(
  operation: OperationObject,
  path: string,
  method: Method,
): { name: string; group: string } {
  // Priority 1: Non-guessed operationId
  const resourceInfo = extractResourceInfo(path);
  if (!isBlank(operation.operationId)) {
    return {
      name: cleanOperationId(operation.operationId),
      group: camelcase(resourceInfo.resourceName),
    };
  }

  // Priority 2: CRUD operation name
  return guessOperationName(method, resourceInfo);
}
