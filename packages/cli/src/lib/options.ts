import { Argument, Option } from 'commander';
import { execFileSync } from 'node:child_process';

import type { Formatter } from './types.ts';

export const specOption: Option = new Option(
  '-s, --spec <spec>',
  'Path to OpenAPI specification file',
);

export const outputOption: Option = new Option(
  '-o, --output <output>',
  'Output directory for the generated SDK',
);

export const formatterArgument: Argument = new Argument(
  '[formatter...]',
  'The formatter and its arguments, after --; it finds the generated code in SDK_IT_OUTPUT',
);

/**
 * Return the correct shell‐expansion syntax for an env var
 * on the current platform (cmd.exe vs POSIX).
 */
export function shellEnv(name: string): string {
  return process.platform === 'win32'
    ? `%${name}%` // Windows cmd.exe
    : `$${name}`; // POSIX shells
}

/** The formatter that the words after `--` give, or none when no word follows it. */
export function formatterOf(words: readonly string[]): Formatter | undefined {
  const [command, ...args] = words;
  return command === undefined ? undefined : [command, ...args];
}

/**
 * Runs the formatter on the generated output, which it finds in SDK_IT_OUTPUT.
 * Generation waits for it and fails when it fails; its stderr is part of the
 * error.
 */
export function runFormatter(
  formatter: Formatter,
  output: string,
  env: NodeJS.ProcessEnv,
): void {
  const [command, ...args] = formatter;
  execFileSync(command, args, {
    env: { ...env, SDK_IT_OUTPUT: output },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
}

/**
 * Parse pagination configuration from CLI option value with dot notation support
 * @param incoming The pagination configuration value (e.g., "false", "true", "guess=false")
 * @returns PaginationConfig object or false
 */
export function parseDotConfig(
  incoming?: string,
): Record<string, unknown> | boolean | undefined {
  if (incoming === 'false') {
    return false;
  }

  if (incoming === 'true') {
    return true;
  }

  if (incoming === undefined || incoming === '') {
    return undefined;
  }

  // Handle dot notation like "guess=false"
  const config: Record<string, unknown> = {};
  const pairs = incoming.split(',');

  for (const pair of pairs) {
    const separator = pair.indexOf('=');
    if (separator !== -1) {
      const key = pair.slice(0, separator);
      const rest = pair.slice(separator + 1);
      const end = rest.indexOf('=');
      const val = end === -1 ? rest : rest.slice(0, end);
      if (val === 'true') {
        config[key] = true;
        continue;
      }
      if (val === 'false') {
        config[key] = false;
        continue;
      }
      config[key] = val; // Keep as string if not boolean
    }
  }

  return config;
}

export function parsePagination(
  config?: ReturnType<typeof parseDotConfig>,
): false | Record<string, unknown> | undefined {
  if (config === true || config === undefined) {
    return undefined;
  }
  if (config === false) {
    return false;
  }
  return config;
}
