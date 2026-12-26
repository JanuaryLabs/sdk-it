import { type Checker, TypeFormatFlags } from '@typescript/native/sync';

import type { ErrorResponder, ResponseItem } from '@sdk-it/core';
import { type TypeDeriver, nodeLocation } from '@sdk-it/core/deriver.js';
import {
  type ThrowSite,
  type ThrownMember,
  type ThrownValue,
  literalOf,
} from '@sdk-it/core/thrown.js';

import { FetchResponse, responseConstruction } from './fetch-response.ts';

/**
 * What Hono sends for an error when the app registers no `app.onError`
 * (hono/dist/hono-base.js `errorHandler`): an error with `getResponse`, an
 * HTTPException, is the body and headers of the `res` it was built with, else
 * its message as text, at its status, and any other error is
 * `Internal Server Error` at 500. The status follows the strict rule of an
 * error handler's: the throw site gives it as one number literal, or the
 * analysis fails.
 */
export class HonoDefaultErrorHandler implements ErrorResponder {
  responsesFor(site: ThrowSite, deriver: TypeDeriver): ResponseItem[] {
    const { checker } = deriver;
    if (!checker.getPropertyOfType(site.type, 'getResponse')) {
      return [text('500', 'Internal Server Error')];
    }
    const res = site.members.get('res');
    if (res) {
      return [
        new FetchResponse(constructedRes(site, res, checker), checker).sentAt(
          status(site, checker),
          deriver,
        ),
      ];
    }
    const message = site.members.get('message');
    const literal = message && literalOf(valueOf(message, checker));
    return [
      text(
        status(site, checker),
        typeof literal === 'string' ? literal : undefined,
      ),
    ];
  }
}

function text(statusCode: string, body: string | undefined): ResponseItem {
  return {
    contentType: 'text/plain',
    headers: [],
    statusCode,
    schema:
      body === undefined
        ? { type: 'string' }
        : { type: 'string', enum: [body] },
  };
}

/** The `new Response(body, init)` an HTTPException's `res` is; getResponse sends its body and headers at the exception's status. */
function constructedRes(site: ThrowSite, res: ThrownMember, checker: Checker) {
  const construction =
    res.kind === 'expression'
      ? responseConstruction(res.expression, checker)
      : undefined;
  if (construction) {
    return construction;
  }
  const at = nodeLocation(site.thrown) ?? 'unknown';
  const given =
    res.kind === 'expression' ? res.expression.getText() : 'its res';
  throw new Error(
    `Hono's default error handler sends the res of the HTTPException thrown at ${at}, and ${given} is no new Response(body, init). Construct the Response in the HTTPException's options, res: new Response(body, init), at ${at}.`,
  );
}

function valueOf(member: ThrownMember, checker: Checker): ThrownValue {
  return member.kind === 'expression'
    ? { kind: 'type', type: checker.getTypeAtLocation(member.expression) }
    : member;
}

function status(site: ThrowSite, checker: Checker): string {
  const member = site.members.get('status');
  const value = member && valueOf(member, checker);
  const literal = value && literalOf(value);
  if (typeof literal === 'number') {
    return String(literal);
  }
  const at = nodeLocation(site.thrown) ?? 'unknown';
  if (member?.kind !== 'expression') {
    throw new Error(
      `Hono's default error handler sends the HTTPException thrown at ${at} at its status, and the analysis reads no status the throw gives it. Give the error a number literal status where it is defined or thrown.`,
    );
  }
  const type = checker.getTypeAtLocation(member.expression);
  throw new Error(
    `Hono's default error handler sends the HTTPException thrown at ${at} with the status ${member.expression.getText()}, whose type is ${checker.typeToString(type, undefined, TypeFormatFlags.NoTruncation)}, not one number literal, so its response cannot be documented. Pass a number literal as the status where the error is constructed, at ${at}.`,
  );
}
