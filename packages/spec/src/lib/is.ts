import type { SchemaObject, SchemaObjectType } from 'openapi3-ts/oas31';

import { isEmpty } from '@sdk-it/core/utils.js';

export function coerceTypes(
  schema: SchemaObject,
  excludeNull = true,
): SchemaObjectType[] {
  const types = Array.isArray(schema.type)
    ? schema.type
    : schema.type
      ? [schema.type]
      : [];
  return excludeNull ? types.filter((type) => type !== 'null') : types;
}

export function isStreamingContentType(
  contentType: string | null | undefined,
): boolean {
  return contentType === 'application/octet-stream';
}

export function isBinaryContentType(
  contentType: string | null | undefined,
): boolean {
  if (isEmpty(contentType)) {
    return false;
  }

  let mainType = contentType.trim();
  const semicolonIndex = mainType.indexOf(';');
  if (semicolonIndex !== -1) {
    mainType = mainType.substring(0, semicolonIndex).trim();
  }
  mainType = mainType.toLowerCase();

  if (mainType.startsWith('text/')) {
    return false;
  }
  if (mainType.endsWith('/json') || mainType.endsWith('+json')) {
    return false;
  }
  if (isXmlContentType(mainType)) {
    return false;
  }
  if (
    mainType === 'application/x-www-form-urlencoded' ||
    mainType === 'multipart/form-data'
  ) {
    return false;
  }

  if (mainType.startsWith('image/')) {
    return true;
  }
  if (mainType.startsWith('audio/')) {
    return true;
  }
  if (mainType.startsWith('video/')) {
    return true;
  }
  if (mainType === 'application/pdf') {
    return true;
  }
  if (mainType === 'application/zip') {
    return true;
  }
  if (mainType === 'application/gzip') {
    return true;
  }
  if (mainType === 'application/x-7z-compressed') {
    return true;
  }
  if (mainType === 'application/x-tar') {
    return true;
  }
  if (mainType.startsWith('application/vnd.openxmlformats-officedocument.')) {
    return true;
  }
  if (mainType.startsWith('application/vnd.ms-')) {
    return true;
  }
  if (mainType === 'application/msword') {
    return true;
  }

  return false;
}

/** Whether `contentType` is an XML media type: `*\/xml` or `*\/*+xml`. */
export function isXmlContentType(
  contentType: string | null | undefined,
): boolean {
  const mainType = contentType?.replace(/;.*$/s, '').trim().toLowerCase();
  return (
    mainType !== undefined &&
    (mainType.endsWith('/xml') || mainType.endsWith('+xml'))
  );
}

/** The status ranges an OpenAPI 3.2 Responses Object may declare. */
export type StatusRange = '1XX' | '2XX' | '3XX' | '4XX' | '5XX';

const statusRanges: readonly StatusRange[] = [
  '1XX',
  '2XX',
  '3XX',
  '4XX',
  '5XX',
];

/**
 * The range that a Responses Object key declares, or undefined for an explicit
 * code or `default`. OpenAPI 3.2 allows only the uppercase `X` wildcard.
 */
export function statusRange(status: string): StatusRange | undefined {
  return statusRanges.find((range) => range === status);
}

export function isSuccessStatusCode(statusCode: number | string): boolean {
  if (typeof statusCode === 'string') {
    return /^2(?:\d{2}|xx)$/i.test(statusCode.trim());
  }
  return statusCode >= 200 && statusCode < 300;
}

export function isErrorStatusCode(statusCode: number | string): boolean {
  if (typeof statusCode === 'string') {
    const statusGroup = +statusCode.slice(0, 1);
    const status = Number(statusCode);
    return (
      status < 200 ||
      status >= 300 ||
      statusGroup >= 4 ||
      statusGroup === 0 ||
      statusGroup === 1
    );
  }
  return statusCode < 200 || statusCode >= 300;
}

export function parseJsonContentType(
  contentType: string | null | undefined,
): 'json' | null {
  if (isEmpty(contentType)) {
    return null;
  }

  // 1. Trim whitespace
  let mainType = contentType.trim();

  // 2. Remove parameters (anything after the first ';')
  const semicolonIndex = mainType.indexOf(';');
  if (semicolonIndex !== -1) {
    mainType = mainType.substring(0, semicolonIndex).trim(); // Trim potential space before ';'
  }

  // 3. Convert to lowercase for case-insensitive comparison
  mainType = mainType.toLowerCase();

  // application/json and every media type with the +json suffix (RFC 6839 §3.1)
  // are JSON; text/json and other */json types are not registered as JSON.
  if (mainType === 'application/json' || mainType.endsWith('+json')) {
    return 'json';
  }
  return null;
}

export function isTextContentType(
  contentType: string | null | undefined,
): boolean {
  if (isEmpty(contentType)) {
    return false; // Handle null, undefined, or empty string
  }

  // 1. Trim whitespace from the input string
  let mainType = contentType.trim();
  // 2. Find the position of the first semicolon (if any) to remove parameters
  const semicolonIndex = mainType.indexOf(';');
  if (semicolonIndex !== -1) {
    // Extract the part before the semicolon and trim potential space
    mainType = mainType.substring(0, semicolonIndex).trim();
  }
  // 3. Convert the main type part to lowercase for case-insensitive comparison
  mainType = mainType.toLowerCase();
  // 4. Compare against the standard text MIME types
  return mainType.startsWith('text/'); // Catch-all for other text/* types
}

/**
 * Checks if a given content type string represents Server-Sent Events (SSE).
 * Handles case-insensitivity, parameters (like charset), and leading/trailing whitespace.
 *
 * @param contentType The content type string to check (e.g., from a Content-Type header).
 * @returns True if the content type is 'text/event-stream', false otherwise.
 */
export function isSseContentType(
  contentType: string | null | undefined,
): boolean {
  if (isEmpty(contentType)) {
    return false; // Handle null, undefined, or empty string
  }

  // 1. Trim whitespace from the input string
  let mainType = contentType.trim();

  // 2. Find the position of the first semicolon (if any) to remove parameters
  const semicolonIndex = mainType.indexOf(';');
  if (semicolonIndex !== -1) {
    // Extract the part before the semicolon and trim potential space
    mainType = mainType.substring(0, semicolonIndex).trim();
  }

  // 3. Convert the main type part to lowercase for case-insensitive comparison
  mainType = mainType.toLowerCase();

  // 4. Compare against the standard SSE MIME type
  return mainType === 'text/event-stream';
}
