import type { CallExpression, NewExpression } from '@typescript/native/ast';

import type { TypeDeriver } from './deriver.ts';
import type { ResponseItem } from './paths.ts';
import type { ThrowSite, ThrownErrorReader } from './thrown.ts';
import type { ResponseScope } from './utils.ts';

/** What a call or construction the scope's handler returns sends, such as `c.json(body, 201)`. */
export type ReturnedValueAnalyzer = (
  scope: ResponseScope,
  deriver: TypeDeriver,
  returned: CallExpression | NewExpression,
) => ResponseItem[];

/** A value the program declares globally, such as the Fetch API's `Response`. */
export interface GlobalDeclaration {
  readonly kind: 'global';
  readonly name: string;
}

/** An export of a module, under any import name and through any re-export, such as `hono/streaming`'s `streamText`. */
export interface ModuleExportDeclaration {
  readonly kind: 'export';
  readonly module: string;
  readonly name: string;
}

/** A declaration the analysis resolves once per program, so a value matches it by identity and never by how its name is spelled. */
export type ReturnedDeclaration = GlobalDeclaration | ModuleExportDeclaration;

/** What a returned call or construction of `declaration` sends. */
export interface DeclaredReturn {
  readonly declaration: ReturnedDeclaration;
  readonly analyzer: ReturnedValueAnalyzer;
}

/** What a framework sends for an error a route throws. */
export interface ErrorResponder {
  responsesFor(site: ThrowSite, deriver: TypeDeriver): ResponseItem[];
}

export interface ResponseAnalyzerOptions {
  /** The analyzer of a returned call or construction of each declaration. */
  readonly returns: readonly DeclaredReturn[];
  /** The analyzer of a returned call or construction of anything `returns` does not declare, such as `c.json(body)`. */
  readonly default: ReturnedValueAnalyzer;
  /** The readers of the members each error class the framework defines carries. */
  readonly errors: readonly ThrownErrorReader[];
  /** What the framework sends for a thrown error when the app registers no error handler. */
  readonly unhandled: ErrorResponder;
}

/**
 * How a framework sends a response: what each value a handler returns sends,
 * what each error it throws carries, and what the framework sends for an
 * error the app does not handle.
 */
export class ResponseAnalyzer {
  readonly returns: readonly DeclaredReturn[];
  readonly default: ReturnedValueAnalyzer;
  readonly errors: readonly ThrownErrorReader[];
  readonly unhandled: ErrorResponder;

  constructor(options: ResponseAnalyzerOptions) {
    this.returns = options.returns;
    this.default = options.default;
    this.errors = options.errors;
    this.unhandled = options.unhandled;
  }
}
