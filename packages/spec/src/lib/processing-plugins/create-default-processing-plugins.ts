import type { DocumentPlugin, IRPlugin } from '../processing.ts';
import { bundleExternalRefs } from './bundle-external-refs.ts';
import { canonicalizeSpec } from './canonicalize-spec.ts';
import { extractInlineSchemas } from './extract-inline-schemas.ts';
import { extractOverviewDocsPlugin } from './extract-overview-docs.ts';
import { inferPagination } from './infer-pagination.ts';
import { normalizeOperationIds } from './normalize-operation-ids.ts';
import { normalizeParameters } from './normalize-parameters.ts';
import { normalizePaths } from './normalize-paths.ts';
import { normalizeRequestBodies } from './normalize-request-bodies.ts';
import { normalizeResponses } from './normalize-responses.ts';
import { normalizeSchemas } from './normalize-schemas.ts';
import { normalizeSecurity } from './normalize-security.ts';
import { normalizeTags } from './normalize-tags.ts';
import { resolveSecuritySchemeUris } from './resolve-security-scheme-uris.ts';

export function createDefaultDocumentPlugins(): DocumentPlugin[] {
  return [
    bundleExternalRefs(),
    normalizePaths(),
    normalizeOperationIds(),
    normalizeTags(),
    normalizeParameters(),
    normalizeResponses(),
    resolveSecuritySchemeUris(),
    normalizeSecurity(),
    normalizeRequestBodies(),
  ];
}

export function createDefaultIRPlugins(
  options: { verbose?: boolean } = {},
): IRPlugin[] {
  return [
    inferPagination(),
    normalizeSchemas(),
    ...(options.verbose ? [extractInlineSchemas()] : []),
    extractOverviewDocsPlugin(),
    canonicalizeSpec(),
  ];
}
