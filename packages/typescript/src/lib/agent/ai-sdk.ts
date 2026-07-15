import { camelcase, snakecase } from 'stringcase';

import {
  type IR,
  type OperationEntry,
  type TunedOperationObject,
  forEachOperation,
  sanitizeTag,
} from '@sdk-it/spec';

export function generateAISDKTools(ir: IR, clientName: string) {
  const groups: Record<
    string,
    {
      tools: string[];
      instructions: string;
      displayName: string;
      name: string;
    }
  > = {};
  forEachOperation(ir, (entry, operation) => {
    const tagDef = ir.tags.find(
      (tag) => snakecase(sanitizeTag(tag.name)) === entry.tag,
    );
    if (!tagDef) {
      console.warn(`No tag details found for tag: ${entry.tag}`);
      return;
    }

    groups[entry.tag] ??= {
      tools: [],
      instructions: '',
      displayName: '',
      name: '',
    };
    groups[entry.tag].tools.push(createTool(entry, operation));
    groups[entry.tag].instructions = tagDef['x-instructions'];
    groups[entry.tag].name = tagDef.name;
    groups[entry.tag].displayName = tagDef['x-name'];
  });
  const imports = [
    `import { z } from 'zod';`,
    `import { tool } from 'ai';`,
    `import * as schemas from './inputs/index.ts';`,
    `import type { ${clientName} } from './client.ts';`,
  ];
  const agent = Object.entries(groups).map(
    ([group, { instructions, tools, displayName }]) => {
      return `export const ${sanitizeTag(camelcase(group))} = (client: ${clientName}) => ({
    name: ${JSON.stringify(displayName ?? '')},
    instructions: ${JSON.stringify(instructions ?? '')},
    tools: { ${tools.join(', ')} }
    })`;
    },
  );

  return [...imports, ...agent].join('\n\n');
}

function createTool(entry: OperationEntry, operation: TunedOperationObject) {
  const schemaName = camelcase(`${operation.operationId} schema`);
  const toolInfo = operation['x-tool'];
  return `${JSON.stringify(toolInfo?.name ?? operation['x-fn-name'])}: tool({
      description: ${JSON.stringify(toolInfo?.description ?? operation.description ?? operation.summary ?? '')},
      inputSchema: schemas.${schemaName},
			execute: async (input) => {
				console.log(${JSON.stringify(`Executing ${operation.operationId} tool with input:`)}, input);
        const response = await client.request(
          ${JSON.stringify(`${entry.method.toUpperCase()} ${entry.path}`)},
          input,
        );
        return JSON.stringify(response);
      },
    })`;
}
