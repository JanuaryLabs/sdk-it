import type { IRPlugin } from '../processing.ts';
import type { ProcessedSchemaObject } from '../types.ts';
import { walkSchemas } from '../walk-schemas.ts';

function sortRecord<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    ),
  );
}

export function canonicalizeSpec(): IRPlugin {
  return {
    name: 'canonicalize-spec',
    process({ spec }) {
      spec.components.schemas = sortRecord(spec.components.schemas);
      for (const walked of walkSchemas(spec)) {
        const schema: ProcessedSchemaObject = walked.schema;
        if (schema.properties) {
          schema.properties = sortRecord(schema.properties);
        }
        if (schema['x-properties']) {
          schema['x-properties'] = sortRecord(schema['x-properties']);
        }
      }
    },
  };
}
