import { Command } from 'commander';
import { execSync } from 'node:child_process';

import { generate } from '@sdk-it/python';
import { loadSpec, toIR } from '@sdk-it/spec';

import {
  formatterArgument,
  formatterOf,
  outputOption,
  runFormatter,
  shellEnv,
  specOption,
} from '../options.ts';
import type { PythonOptions } from '../types.ts';

export default new Command('python')
  .description('Generate Python SDK')
  .addOption(specOption.makeOptionMandatory(true))
  .addOption(outputOption.makeOptionMandatory(true))
  .requiredOption('-n, --name <name>', 'Name of the generated client')
  .option('-v, --verbose', 'Verbose output', false)
  .addArgument(formatterArgument)
  .action(async (formatter: string[], options: PythonOptions) => {
    await runPython({ ...options, formatter: formatterOf(formatter) });
  });

async function runPython(options: PythonOptions) {
  const spec = await toIR({ spec: (await loadSpec(options.spec)).spec }, true);
  await generate(spec, {
    output: options.output,
    mode: options.mode || 'full',
    name: options.name,
    formatCode: ({ output }: { output: string }) => {
      if (options.formatter) {
        runFormatter(options.formatter, output, process.env);
      } else {
        try {
          // Try black first (more common)
          execSync(`black ${shellEnv('SDK_IT_OUTPUT')}`, {
            env: { ...process.env, SDK_IT_OUTPUT: output },
            stdio: options.verbose ? 'inherit' : 'pipe',
          });
        } catch {
          try {
            // Fallback to ruff format if black is not available
            execSync(`ruff format ${shellEnv('SDK_IT_OUTPUT')}`, {
              env: { ...process.env, SDK_IT_OUTPUT: output },
              stdio: options.verbose ? 'inherit' : 'pipe',
            });
          } catch {
            // If neither formatter is available, continue without formatting
            if (options.verbose) {
              console.warn(
                'No Python formatter found (black or ruff). Skipping formatting.',
              );
            }
          }
        }
      }
    },
  });
}
