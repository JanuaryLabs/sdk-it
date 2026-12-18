import type { PaginationConfig } from '@sdk-it/spec';

/** A formatter command and its arguments, as the words after `--` give them. */
export type Formatter = readonly [command: string, ...args: string[]];

/**
 * TypeScript generator options
 */
export interface TypeScriptOptions {
  spec: string;
  output: string;
  mode?: 'full' | 'minimal';
  name: string;
  verbose?: boolean;
  packageName: string;
  useTsExtension?: boolean;
  formatter?: Formatter;
  install?: boolean;
  defaultFormatter?: boolean;
  readme?: boolean;
  publish?: string;
  pagination?: PaginationConfig | false;
}
