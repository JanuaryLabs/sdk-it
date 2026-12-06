import type { PaginationConfig } from '@sdk-it/spec';

/** A formatter command and its arguments, as the words after `--` give them. */
export type Formatter = readonly [command: string, ...args: string[]];

/**
 * Base interface for all generator options
 */
export interface BaseGeneratorOptions {
  spec: string;
  output: string;
  mode?: 'full' | 'minimal';
  name: string;
  verbose?: boolean;
}

/**
 * TypeScript generator options
 */
export interface TypeScriptOptions extends BaseGeneratorOptions {
  packageName: string;
  useTsExtension?: boolean;
  formatter?: Formatter;
  install?: boolean;
  defaultFormatter?: boolean;
  readme?: boolean;
  publish?: string;
  pagination?: PaginationConfig | false;
}

/**
 * Python generator options
 */
export interface PythonOptions extends BaseGeneratorOptions {
  formatter?: Formatter;
}

/**
 * Dart generator options
 */
export interface DartOptions extends BaseGeneratorOptions {
  formatter?: Formatter;
  pagination?: PaginationConfig | false;
}
