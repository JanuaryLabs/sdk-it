import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

import { valueAtPointer } from '@sdk-it/core/json-pointer.js';

export interface PreparedRequest {
  url: URL;
  init: Omit<RequestInit, 'headers'> & { headers: Headers };
  parse(response: Response): Promise<unknown>;
}

interface RequestOptions {
  signal?: AbortSignal;
  headers?: [string, string][] | Record<string, string>;
}

/**
 * The client of a generated SDK. `@sdk-it/runtime` declares its class, but
 * depends on this package, so the type cannot come from there
 * (docs/copied-from-runtime.md).
 */
export interface GeneratedClient {
  request(
    endpoint: string,
    input: unknown,
    options?: RequestOptions,
  ): Promise<unknown>;
  prepare(
    endpoint: string,
    input: unknown,
    options?: RequestOptions,
  ): Promise<PreparedRequest>;
  setOptions(options: object): void;
}

/** What a generated client throws for a response that is not ok. */
export interface StatusError extends Error {
  readonly status: number;
  readonly headers: Headers;
  data: unknown;
}

export type StatusErrorClass = new (...args: never[]) => StatusError;

function isClient(value: unknown): value is GeneratedClient {
  return (
    typeof value === 'object' &&
    value !== null &&
    'request' in value &&
    typeof value.request === 'function' &&
    'prepare' in value &&
    typeof value.prepare === 'function' &&
    'setOptions' in value &&
    typeof value.setOptions === 'function'
  );
}

// The status classes share a static `create`, which ParseError does not have.
function isStatusErrorClass(value: unknown): value is StatusErrorClass {
  return (
    typeof value === 'function' &&
    Object.prototype.isPrototypeOf.call(Error, value) &&
    'create' in value &&
    typeof value.create === 'function'
  );
}

/**
 * A module that a test generated. A read names an export, or a value inside
 * one by its keys, and fails when the module holds nothing there or another
 * kind of value.
 */
export class GeneratedModule {
  readonly #name: string;
  readonly #exports: unknown;

  constructor(name: string, exports: unknown) {
    this.#name = name;
    this.#exports = exports;
  }

  value(name: string, ...keys: string[]): unknown {
    return this.#read([name, ...keys]);
  }

  /** The names of the module's exports, or the keys of a value inside it. */
  keys(...keys: string[]): string[] {
    const value = this.#read(keys);
    assert.ok(
      typeof value === 'object' && value !== null,
      `${this.#label(keys)} is not an object`,
    );
    return Object.keys(value);
  }

  schema(name: string, ...keys: string[]): z.ZodType {
    const value = this.value(name, ...keys);
    assert.ok(
      value instanceof z.ZodType,
      `${this.#label([name, ...keys])} is not a zod schema`,
    );
    return value;
  }

  call(name: string, ...args: unknown[]): unknown {
    const value = this.value(name);
    assert.ok(
      typeof value === 'function',
      `${this.#label([name])} is not a function`,
    );
    return Reflect.apply(value, undefined, args);
  }

  client(name: string): GeneratedClient {
    const value = this.value(name);
    assert.ok(isClient(value), `${this.#label([name])} is not a client`);
    return value;
  }

  createClient(factory: string, settings: object): GeneratedClient {
    const value = this.call(factory, settings);
    assert.ok(
      isClient(value),
      `${this.#label([factory])} does not return a client`,
    );
    return value;
  }

  errorClass(name: string): StatusErrorClass {
    const value = this.value(name);
    assert.ok(
      isStatusErrorClass(value),
      `${this.#label([name])} is not a status error class`,
    );
    return value;
  }

  #read(keys: string[]): unknown {
    const value = valueAtPointer(this.#exports, keys);
    assert.ok(value !== undefined, `${this.#label(keys)} is not there`);
    return value;
  }

  #label(keys: string[]): string {
    return `${keys.join('.')} of ${this.#name}`;
  }
}

export async function loadGeneratedModule(
  path: string,
): Promise<GeneratedModule> {
  return new GeneratedModule(path, await import(pathToFileURL(path).href));
}
