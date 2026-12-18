import { forEachOperation } from '../for-each-operation.js';
import { toPagination } from '../pagination/pagination.js';
import type { IRPlugin } from '../processing.js';

export function inferPagination(): IRPlugin {
  return {
    name: 'infer-pagination',
    process({ spec, options }) {
      forEachOperation(spec, (_entry, operation) => {
        const pagination =
          options.pagination.enabled && options.pagination.guess
            ? toPagination(spec, operation)
            : undefined;
        if (pagination === undefined) {
          delete operation['x-pagination'];
        } else {
          operation['x-pagination'] = pagination;
        }
      });
    },
  };
}
