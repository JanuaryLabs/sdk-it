import { createDefaultIRPlugins } from './processing-plugins/create-default-processing-plugins.ts';
import { type ProcessSpecConfig, processSpec } from './processing.ts';
import type { IR } from './types.ts';

export async function toIR(
  config: ProcessSpecConfig,
  verbose = false,
): Promise<IR> {
  const result = await processSpec({
    ...config,
    irPlugins: config.irPlugins ?? createDefaultIRPlugins({ verbose }),
  });
  return result.spec;
}
