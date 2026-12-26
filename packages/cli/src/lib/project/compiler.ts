import {
  API,
  DiagnosticCategory,
  formatDiagnosticsWithColorAndContext,
} from '@typescript/native/sync';
import { atomicWrite } from '@zukhruf/fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { type PackageManifest, parseManifest } from '../package-manifest.ts';

/** The API types the category of a diagnostic as a number. */
const errorCategory: number = DiagnosticCategory.Error;

export async function compileGeneratedPackage(
  output: string,
  packageName: string,
): Promise<void> {
  using api = new API();
  const config = api.parseJsonConfigFileContent(
    {
      compilerOptions: {
        declaration: true,
        module: 'esnext',
        moduleResolution: 'bundler',
        noEmitOnError: true,
        outDir: 'dist',
        rewriteRelativeImportExtensions: true,
        rootDir: 'src',
        skipLibCheck: true,
        target: 'esnext',
        verbatimModuleSyntax: true,
      },
      include: ['src'],
    },
    { configDirectory: output },
  );
  using program = api.createProgram(config.fileNames, config.options);
  const result = program.emit();
  const diagnostics = [...config.errors, ...result.diagnostics].filter(
    (diagnostic) => diagnostic.category === errorCategory,
  );
  if (result.emitSkipped || diagnostics.length > 0) {
    throw new Error(
      `Failed to compile generated client:\n${formatDiagnosticsWithColorAndContext(diagnostics, program)}`,
    );
  }

  await synchronizeGeneratedManifest(output, packageName);
}

async function synchronizeGeneratedManifest(
  output: string,
  packageName: string,
): Promise<void> {
  const manifestPath = join(output, 'package.json');
  const existing = parseManifest(
    await readFile(manifestPath, 'utf8'),
    manifestPath,
  );
  const manifest = generatedPackageManifest(packageName, existing);
  await atomicWrite(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
    clock: globalThis,
  });
}

export function generatedPackageManifest(
  packageName: string,
  manifest: PackageManifest,
): PackageManifest {
  return Object.assign(manifest, {
    name: packageName,
    version: '0.0.1',
    type: 'module',
    main: './dist/index.js',
    module: './dist/index.js',
    types: './dist/index.d.ts',
    publishConfig: Object.assign({}, manifest.publishConfig, {
      access: 'public',
    }),
    exports: Object.assign({}, manifest.exports, {
      './package.json': './package.json',
      '.': {
        types: './dist/index.d.ts',
        import: './dist/index.js',
        default: './dist/index.js',
      },
    }),
    dependencies: Object.assign({}, manifest.dependencies, {
      'fast-content-type-parse': '^4.0.1',
      zod: '^4.6.7',
    }),
  });
}
