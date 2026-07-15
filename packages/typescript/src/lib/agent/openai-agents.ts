import { camelcase } from 'stringcase';

import {
  type IR,
  type OperationEntry,
  type TunedOperationObject,
  forEachOperation,
  sanitizeTag,
} from '@sdk-it/spec';

export function generateOpenAIAgentTools(spec: IR) {
  const groups: Record<string, string[]> = {};
  forEachOperation(spec, (entry, operation) => {
    groups[entry.tag] ??= [];
    groups[entry.tag].push(createTool(entry, operation));
  });
  const imports = [
    `import { z } from 'zod';`,
    `import { tool } from '@openai/agents';`,
    `import * as schemas from './inputs/index.ts';`,
  ];
  const tools = Object.entries(groups).map(([group, tools]) => {
    return `export const ${sanitizeTag(camelcase(group))} = [${tools.join(', ')}];`;
  });

  return [...imports, ...tools].join('\n\n');
}

function createTool(entry: OperationEntry, operation: TunedOperationObject) {
  const schemaName = camelcase(`${operation.operationId} schema`);
  return `tool({
      description: ${JSON.stringify(operation.description ?? operation.summary ?? '')},
      name: ${JSON.stringify(operation['x-fn-name'])},
      parameters: toOpenAIAgentParameters(schemas.${schemaName}),
			execute: async (input, maybeContext) => {
				console.log(${JSON.stringify(`Executing ${operation.operationId} tool with input:`)}, input);
        const context = coerceContext(maybeContext?.context);
        const client = context.client;
        const response = await client.request(
          ${JSON.stringify(`${entry.method.toUpperCase()} ${entry.path}`)},
          input as any,
        );
        return JSON.stringify(response);
      },
    })`;
}
