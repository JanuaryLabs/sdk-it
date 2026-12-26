import {
  type IR,
  type OperationEntry,
  type TunedOperationObject,
  carriesBinary,
  forEachOperation,
  inputEndpoint,
  inputName,
  operationInputs,
} from '@sdk-it/spec';

import { stringLiteral } from '../emitters/literal.ts';
import type { GroupNamer } from '../group-identifier.ts';
import { type MakeImportFn } from '../import-utilities.ts';
import { inputSchemaName } from '../input-schema-name.ts';
import { descriptionLiteral } from './description-literal.ts';

/** The imports of agents.ts. */
export function openAIAgentsImports(makeImport: MakeImportFn): string[] {
  return [
    `import { z } from 'zod';`,
    `import { tool } from '@openai/agents';`,
    `import * as schemas from '${makeImport('./inputs/index')}';`,
  ];
}

export function generateOpenAIAgentTools(
  spec: IR,
  makeImport: MakeImportFn,
  groupName: GroupNamer,
): string {
  const groups: Record<string, string[]> = {};
  forEachOperation(spec, (entry, operation) => {
    (groups[entry.tag] ??= []).push(...createTools(spec, entry, operation));
  });
  const tools = Object.entries(groups).map(([group, tools]) => {
    return `export const ${groupName(group)} = [${tools.join(', ')}];`;
  });

  return [...openAIAgentsImports(makeImport), ...tools].join('\n\n');
}

/**
 * One tool per input of `operation` that a JSON tool call can send: the
 * preferred input under the tool's own name, each variant under its encoding.
 */
function createTools(
  spec: IR,
  entry: OperationEntry,
  operation: TunedOperationObject,
) {
  // tool() of @openai/agents requires a description.
  const description =
    [operation.description, operation.summary].find(Boolean) ?? '';
  const endpoint = `${entry.method.toUpperCase()} ${entry.path}`;
  return operationInputs(spec, operation)
    .filter((input) => !carriesBinary(spec, input))
    .map(
      (input) => `tool({
      description: ${descriptionLiteral(description, endpoint)},
      name: ${stringLiteral(inputName(operation['x-fn-name'], input))},
      parameters: schemas.${inputSchemaName(operation.operationId, input)},
			execute: async (input, maybeContext) => {
        const context = coerceContext(maybeContext?.context);
        const client = context.client;
        const response = await client.request(
          ${stringLiteral(inputEndpoint(endpoint, input))} ,
          input as any,
        );
        return JSON.stringify(response);
      },
    })`,
    );
}
