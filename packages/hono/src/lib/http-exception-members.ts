import type { Expression } from '@typescript/native/ast';
import {
  isIdentifier,
  isObjectLiteralExpression,
  isPropertyAssignment,
  isShorthandPropertyAssignment,
  isSpreadAssignment,
} from '@typescript/native/ast/is';
import type { Checker, Symbol as TsSymbol } from '@typescript/native/sync';
import { readFileSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

import { propertyKey } from '@sdk-it/core/deriver.js';
import {
  OuterExpressionKinds,
  skipOuterExpressions,
} from '@sdk-it/core/outer-expressions.js';
import type {
  ConstructedErrorReader,
  Construction,
  ThrownMember,
  ThrownMembers,
} from '@sdk-it/core/thrown.js';

/** The options members HTTPException keeps: `super(options?.message, { cause: options?.cause })` and `this.res = options?.res`. */
const optionMembers = new Set(['message', 'cause', 'res']);

/**
 * The members Hono's HTTPException takes from its construction,
 * `new HTTPException(status = 500, { message = '', cause, res })`
 * (hono/dist/http-exception.js). Hono ships only its declaration, which has no
 * constructor body to read, so this reader holds that knowledge.
 */
export class HTTPExceptionMembers implements ConstructedErrorReader {
  construct(
    construction: Construction,
    errorClass: TsSymbol,
    checker: Checker,
  ): ThrownMembers | undefined {
    if (!isHTTPException(errorClass)) {
      return undefined;
    }
    const members = new Map<string, ThrownMember>();
    const [status, options] = construction.arguments ?? [];
    if (status) {
      members.set('status', {
        kind: 'expression',
        expression: status,
        scope: construction,
      });
    } else {
      members.set('status', { kind: 'literal', value: 500 });
    }
    const read = (name: string, expression: Expression) => {
      if (optionMembers.has(name)) {
        members.set(name, {
          kind: 'expression',
          expression,
          scope: construction,
        });
      }
    };
    const literal =
      options &&
      skipOuterExpressions(options, OuterExpressionKinds.Parentheses);
    if (
      !literal ||
      (isObjectLiteralExpression(literal) &&
        !literal.properties.some(isSpreadAssignment))
    ) {
      // Error's message is '' when `options?.message` is undefined; a property below replaces it.
      members.set('message', { kind: 'literal', value: '' });
    }
    if (literal && isObjectLiteralExpression(literal)) {
      for (const property of literal.properties) {
        if (isPropertyAssignment(property)) {
          const key = propertyKey(property.name, checker);
          if (key !== undefined) {
            read(key, property.initializer);
          }
        } else if (
          isShorthandPropertyAssignment(property) &&
          isIdentifier(property.name)
        ) {
          read(property.name.text, property.name);
        }
      }
    }
    return members;
  }
}

/** Whether `errorClass` is the HTTPException that the `hono` package declares. */
function isHTTPException(errorClass: TsSymbol): boolean {
  return (
    errorClass.name === 'HTTPException' &&
    errorClass.declarations.some((handle) => {
      const declaration = handle.resolve();
      return (
        declaration !== undefined &&
        packageOf(declaration.getSourceFile().fileName) === 'hono'
      );
    })
  );
}

/**
 * The name in the nearest package.json above `fileName` that has one.
 * A copy of `packageOf` in packages/generic/src/lib/generic.ts
 * (docs/copied-from-generic.md).
 */
function packageOf(fileName: string): string | undefined {
  let manifest = findPackageJSON(pathToFileURL(fileName));
  while (manifest) {
    const json: unknown = JSON.parse(readFileSync(manifest, 'utf8'));
    if (
      typeof json === 'object' &&
      json !== null &&
      'name' in json &&
      typeof json.name === 'string'
    ) {
      return json.name;
    }
    const folder = dirname(manifest);
    if (dirname(folder) === folder) {
      return undefined;
    }
    manifest = findPackageJSON(pathToFileURL(folder));
  }
  return undefined;
}
