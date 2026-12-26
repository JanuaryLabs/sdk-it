import type {
  Expression,
  NewExpression,
  Node,
  ObjectLiteralExpression,
} from '@typescript/native/ast';
import {
  isArrowFunction,
  isBlock,
  isCallExpression,
  isExpression,
  isFunctionExpression,
  isIdentifier,
  isNewExpression,
  isNullLiteral,
  isObjectLiteralExpression,
  isPropertyAssignment,
  isReturnStatement,
  isShorthandPropertyAssignment,
  isVariableDeclaration,
} from '@typescript/native/ast/is';
import {
  type Checker,
  SymbolFlags,
  type Type,
  TypeFlags,
} from '@typescript/native/sync';

import type { ResponseItem } from '@sdk-it/core';
import {
  type TypeDeriver,
  propertyKey,
  referencedSymbol,
} from '@sdk-it/core/deriver.js';
import {
  isOuterExpression,
  skipOuterExpressions,
} from '@sdk-it/core/outer-expressions.js';
import type { ThrownBinding } from '@sdk-it/core/thrown.js';

import { getConstantValue } from './constant-value.ts';

/** The media type of a Content-Type header, or undefined when it names none. */
function normalizeContentType(value: string | undefined) {
  const mediaType = value?.split(';')[0]?.trim();
  return mediaType === '' ? undefined : mediaType;
}

function resolveHeadersObject(
  headersNode: Node | undefined,
  checker: Checker,
): ObjectLiteralExpression | undefined {
  if (!headersNode) {
    return undefined;
  }
  const unwrapObjectLiteral = (
    expression: Expression,
  ): ObjectLiteralExpression | undefined => {
    const value = skipOuterExpressions(expression);
    return isObjectLiteralExpression(value) ? value : undefined;
  };
  if (isObjectLiteralExpression(headersNode)) {
    return headersNode;
  }
  if (isOuterExpression(headersNode)) {
    return resolveHeadersObject(headersNode.expression, checker);
  }
  if (
    isNewExpression(headersNode) &&
    referencedSymbol(headersNode.expression, checker) ===
      checker.resolveName('Headers', SymbolFlags.Value, undefined, false)
  ) {
    const [init] = headersNode.arguments ?? [];
    return init ? resolveHeadersObject(init, checker) : undefined;
  }
  if (isCallExpression(headersNode)) {
    const callee = skipOuterExpressions(headersNode.expression);
    if (isArrowFunction(callee) || isFunctionExpression(callee)) {
      if (isExpression(callee.body)) {
        const bodyLiteral = unwrapObjectLiteral(callee.body);
        if (bodyLiteral) {
          return bodyLiteral;
        }
      }
      if (isBlock(callee.body)) {
        for (const statement of callee.body.statements) {
          const returned =
            isReturnStatement(statement) && statement.expression
              ? unwrapObjectLiteral(statement.expression)
              : undefined;
          if (returned) {
            return returned;
          }
        }
      }
    }
  }
  if (isShorthandPropertyAssignment(headersNode)) {
    const symbol = checker.getShorthandAssignmentValueSymbol(headersNode);
    const decl = (
      symbol?.valueDeclaration ?? symbol?.declarations[0]
    )?.resolve();
    if (decl && isVariableDeclaration(decl) && decl.initializer) {
      return resolveHeadersObject(decl.initializer, checker);
    }
  }
  if (isIdentifier(headersNode)) {
    const symbol = checker.getSymbolAtLocation(headersNode);
    const decl = (
      symbol?.valueDeclaration ?? symbol?.declarations[0]
    )?.resolve();
    if (decl && isVariableDeclaration(decl) && decl.initializer) {
      return resolveHeadersObject(decl.initializer, checker);
    }
  }
  return undefined;
}

function getHeaderValue(
  headersNode: Node | undefined,
  headerName: string,
  checker: Checker,
) {
  const headersObject = resolveHeadersObject(headersNode, checker);
  if (!headersObject) {
    return undefined;
  }
  for (const prop of headersObject.properties) {
    if (!isPropertyAssignment(prop)) {
      continue;
    }
    const key = propertyKey(prop.name, checker);
    if (key?.toLowerCase() !== headerName.toLowerCase()) {
      continue;
    }
    const value = getConstantValue(checker, prop.initializer);
    return typeof value === 'string' ? value : undefined;
  }
  return undefined;
}

function isJsonContentType(contentType: string) {
  return contentType.endsWith('/json') || contentType.endsWith('+json');
}

function isTextContentTypeValue(contentType: string) {
  return contentType.startsWith('text/');
}

export function inferContentType(
  body: Node | undefined,
  headers: Node | undefined,
  defaultContentType: string,
  checker: Checker,
): string {
  if (!body) {
    return 'empty';
  }
  return (
    normalizeContentType(getHeaderValue(headers, 'Content-Type', checker)) ??
    defaultContentType
  );
}

export function getHeaderKeys(
  headersNode: Node | undefined,
  checker: Checker,
): string[] {
  if (!headersNode) {
    return [];
  }
  const type = checker.getTypeAtLocation(
    resolveHeadersObject(headersNode, checker) ?? headersNode,
  );
  return checker.getPropertiesOfType(type).map((prop) => prop.name);
}

function isStringType(type: Type): boolean {
  if (type.isUnionType()) {
    return type.getTypes().every(isStringType);
  }
  return (type.flags & TypeFlags.StringLike) !== 0;
}

/** `node` when it constructs the program's global Response, matched by its callee's symbol. */
export function responseConstruction(
  node: Expression,
  checker: Checker,
): NewExpression | undefined {
  const construction = skipOuterExpressions(node);
  return isNewExpression(construction) &&
    referencedSymbol(construction.expression, checker) ===
      checker.resolveName('Response', SymbolFlags.Value, undefined, false)
    ? construction
    : undefined;
}

/**
 * What a construction `new Response(body, init)` of the Fetch API's Response
 * sends: its body, the status and headers of its init, and its content type,
 * the init's Content-Type header, else `text/plain` for a string body, as
 * Fetch's body extraction sets it.
 */
export class FetchResponse {
  readonly body: Expression | undefined;
  readonly status: Expression | undefined;
  readonly headers: Node | undefined;
  readonly contentType: string;

  constructor(node: NewExpression, checker: Checker) {
    const [argument, init] = node.arguments ?? [];
    // A body of null sends nothing, as for c.body(null) in defaultResponseAnalyzer.
    this.body = argument && isNullLiteral(argument) ? undefined : argument;
    let status: Expression | undefined;
    let headers: Node | undefined;
    if (init && isObjectLiteralExpression(init)) {
      for (const prop of init.properties) {
        if (isShorthandPropertyAssignment(prop)) {
          if (prop.name.getText() === 'headers') {
            headers = prop;
          }
          continue;
        }
        if (!isPropertyAssignment(prop)) {
          continue;
        }
        const key = propertyKey(prop.name, checker);
        if (key === 'status') {
          status = prop.initializer;
        } else if (key === 'headers') {
          headers = prop.initializer;
        }
      }
    }
    this.status = status;
    this.headers = headers;
    this.contentType = inferContentType(
      this.body,
      headers,
      this.body && isStringType(checker.getTypeAtLocation(this.body))
        ? 'text/plain'
        : 'application/octet-stream',
      checker,
    );
  }

  /** The response it sends at `statusCode`, its body read for `binding` in an error handler. */
  sentAt(
    statusCode: string,
    deriver: TypeDeriver,
    binding?: ThrownBinding,
  ): ResponseItem {
    const normalized = this.contentType.toLowerCase();
    const serialized =
      isJsonContentType(normalized) || isTextContentTypeValue(normalized);
    return {
      headers: getHeaderKeys(this.headers, deriver.checker),
      contentType: this.contentType,
      statusCode,
      response:
        this.body && serialized
          ? deriver.serializeNode(this.body, binding)
          : undefined,
    };
  }
}
