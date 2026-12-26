import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { type Plugin, type Rolldown, normalizePath } from 'vite';

import {
  AnalysisSources,
  type DocumentDiagnostic,
  renderImport,
} from '@sdk-it/content-mapper';

/** The extensions an imported OpenAPI document ends with: YAML, and JSON under a name TypeScript accepts for a mapped file. */
const extensions = ['.openapi.yaml', '.openapi'];

const isDocument = (path: string) =>
  extensions.some((extension) => path.endsWith(extension));

/**
 * The document that an import names, or that a module's URL names: Vite
 * rewrites an import of the document to its module's URL
 * (`/src/store.openapi.yaml.ts`), and a module that Vitest's file system
 * cache restores requests that URL without resolving the document first.
 */
function documentOf(source: string): string | undefined {
  if (isDocument(source)) return source;
  const document = source.slice(0, -'.ts'.length);
  return source.endsWith('.ts') && isDocument(document) ? document : undefined;
}

/**
 * Serves an imported OpenAPI document as its SDK module, rendered by
 * `@sdk-it/content-mapper` as the TypeScript content mapper renders it:
 * `import { store } from './store.openapi.yaml'`. The module's id is the
 * document's path with `.ts` added, so Vite strips its types. A derived
 * document's backend keeps its TypeScript process open between renders, until
 * Vite closes the bundle (the end of a build, or the dev server's close).
 */
export class DocumentImports {
  readonly #sources = new AnalysisSources();

  toPlugin(): Plugin {
    const sources = this.#sources;
    async function load(this: Rolldown.PluginContext, id: string) {
      return loadDocument(this, id, sources);
    }
    return {
      name: 'sdk-it:imports',
      enforce: 'pre',
      // Vite's dependency scan bundles the app with Rolldown, which calls this
      // plugin's resolveId but not its load, and reads the module from disk.
      // A plugin in optimizeDeps.rolldownOptions.plugins loads it there, so
      // the scan follows the SDK to the packages it imports.
      configEnvironment: () => ({
        optimizeDeps: {
          rolldownOptions: {
            plugins: [{ name: 'sdk-it:imports:scan', load }],
          },
        },
      }),
      async resolveId(source, importer, options) {
        const document = documentOf(source);
        // A package.json subpath import (`#store`) names the document by its
        // alias, so only its resolution shows that it is a document.
        const subpath = document === undefined && source.startsWith('#');
        if (document === undefined && !subpath) return null;
        const resolved = await this.resolve(document ?? source, importer, {
          ...options,
          skipSelf: true,
        });
        // Vite's dev server leaves `external` out, and passes on 'relative'.
        if (!resolved || Boolean(resolved.external)) return null;
        if (subpath && !isDocument(resolved.id)) return resolved;
        return `${resolved.id}.ts`;
      },
      load,
      closeBundle: () => sources[Symbol.dispose](),
      // A change to a file the document references reloads the module through
      // addWatchFile, but the module's id is not the document's own path, so
      // Vite does not tie a change of the document itself to it.
      hotUpdate({ file, modules }) {
        if (!isDocument(file)) return;
        const module = this.environment.moduleGraph.getModuleById(
          `${normalizePath(file)}.ts`,
        );
        return module ? [...modules, module] : modules;
      },
    };
  }
}

/** Renders the document of the module id `<document>.ts` as its SDK module. */
async function loadDocument(
  context: Rolldown.PluginContext,
  id: string,
  sources: AnalysisSources,
) {
  const file = id.slice(0, -'.ts'.length);
  if (!id.endsWith('.ts') || !isDocument(file)) return null;
  const content = await readFile(file, 'utf8');
  const document = await renderImport(file, content, sources);
  for (const uri of document.documents) {
    if (uri.startsWith('file:')) context.addWatchFile(fileURLToPath(uri));
  }
  const fail = (problem: DocumentDiagnostic) =>
    context.error({
      message: problem.message,
      id: file,
      loc: { file, ...position(content, problem.range.start) },
    });
  if (document.kind === 'failed') return fail(document.diagnostics[0]);
  // A document with YAML errors can still render; it does not run until it is fixed.
  const [yamlError] = document.diagnostics;
  if (yamlError) return fail(yamlError);
  // Vite's SSR runner compiles modules with `new AsyncFunction(code)`, and V8's
  // eval cache keeps each such source, so every reload would leak a module. V8
  // does not cache a source with a tagged template; a build drops this dead code.
  return `${document.text}\nif (0) (() => {})\`\`;\n`;
}

/** The line (from 1) and column (from 0) of `index` in `text`, as Rollup reports a location. */
function position(text: string, index: number) {
  const before = text.slice(0, index);
  const lineStart = before.lastIndexOf('\n') + 1;
  return { line: before.split('\n').length, column: index - lineStart };
}
