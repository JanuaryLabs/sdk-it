import nx from '@nx/eslint-plugin';
import zukhruf from '@zukhruf/eslint';
import modernNode from '@zukhruf/eslint/modern-node';
import { manifest, moduleBoundaries } from '@zukhruf/eslint/nx';
import { createNodeResolver } from 'eslint-plugin-import-x';
import { defineConfig } from 'eslint/config';

const typescriptMessage =
  "Import TypeScript 7 from '@typescript/native/*'. The root 'typescript' package is the TypeScript 6 API that Nx and typescript-eslint load.";
const typescriptPath = { name: 'typescript', message: typescriptMessage };
const typescriptSubpaths = {
  group: ['typescript/*'],
  message: typescriptMessage,
};
const zodSubpathMessage =
  "Import zod from 'zod'. sdk-it supports zod 4 only, and the 'zod/v3' and 'zod/v4' subpaths are for zod 3 interop.";
const zodSubpaths = { regex: '^zod/v[34](/|$)', message: zodSubpathMessage };
const zodSubpathLiteral = 'Literal[value=/^zod\\/v[34](\\/|$)/]';
export const importBans = {
  paths: [typescriptPath],
  patterns: [typescriptSubpaths, zodSubpaths],
};

// no-restricted-imports reads only import and export declarations.
const syntaxBans = [
  {
    selector: `ImportExpression > ${zodSubpathLiteral}.source`,
    message: zodSubpathMessage,
  },
  {
    selector: `CallExpression[callee.name='require'] > ${zodSubpathLiteral}.arguments`,
    message: zodSubpathMessage,
  },
  {
    // z.instanceof(Blob) reads the Blob global when the schema is built:
    // it throws where Blob is missing, and a Blob from another realm or
    // a polyfill fails instanceof (e62c4e1, docs/recipes/file-upload.md).
    selector:
      "CallExpression[callee.object.name='z'][callee.property.name='instanceof'] > Identifier.arguments[name='Blob']",
    message:
      'Use z.custom<Blob>() for a binary field. z.instanceof(Blob) needs the Blob global at run time and rejects a Blob from another realm.',
  },
];
const commonJsMessage =
  'Shipped code resolves and loads modules as ES modules: import.meta.resolve, or ZodEvaluator.resolve for a module an analyzed project imports (it resolves with the project customConditions). sdk-it has no CommonJS path.';

export const sharedConfig = [
  ...nx.configs['flat/base'],
  ...nx.configs['flat/typescript'],
  ...nx.configs['flat/javascript'],
  ...zukhruf.configs['base'],
  ...zukhruf.configs['tests'],
  ...zukhruf.configs['diagnostics'],
  ...zukhruf.configs['env'],
  ...zukhruf.configs['shadcn'],
  ...zukhruf.configs['nx-project-json'],
  ...zukhruf.configs['github-actions'],
  ...manifest.configs.recommended,
  {
    // A relative import names the .ts or .tsx file, as Node.js and tsc's
    // rewriteRelativeImportExtensions read it. zukhruf's base (0.8.667) warns
    // on ./x.js; this entry makes it an error until base does (#9353, #9354).
    // The resolver maps ./x.js to x.ts, so --fix rewrites it. A package
    // subpath (@sdk-it/core/program.js) names a dist file and keeps .js.
    name: 'sdk-it/relative-imports-name-the-ts-file',
    files: ['**/*.ts', '**/*.tsx'],
    settings: {
      'import-x/resolver-next': [
        createNodeResolver({
          extensions: ['.ts', '.tsx', '.js', '.mjs', '.json'],
          extensionAlias: { '.js': ['.ts', '.tsx', '.js'] },
        }),
      ],
    },
    rules: {
      'import-x/extensions': [
        'error',
        'ignorePackages',
        {
          checkTypeImports: true,
          fix: true,
          pattern: { js: 'never', ts: 'always', tsx: 'always' },
          pathGroupOverrides: [
            { pattern: '#*', action: 'ignore' },
            { pattern: '#*/**', action: 'ignore' },
            { pattern: '@*/**', action: 'ignore' },
            { pattern: '[!.]*/**', action: 'ignore' },
          ],
        },
      ],
    },
  },
  {
    ignores: [
      '**/dist',
      '**/vite.config.*.timestamp*',
      '**/vitest.config.*.timestamp*',
      '**/build',
      '**/.react-router',
    ],
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
    rules: {
      '@nx/enforce-module-boundaries': ['error', moduleBoundaries()],
    },
  },
  {
    files: [
      '**/*.test.ts',
      '**/*.test.tsx',
      '**/*.test.js',
      '**/*.test.jsx',
      '**/*.spec.ts',
      '**/*.spec.tsx',
      '**/*.spec.js',
      '**/*.spec.jsx',
      '**/test/**/*.ts',
      '**/test/**/*.tsx',
      '**/test/**/*.js',
      '**/test/**/*.jsx',
      '**/tests/**/*.ts',
      '**/tests/**/*.tsx',
      '**/tests/**/*.js',
      '**/tests/**/*.jsx',
    ],
    rules: {
      '@nx/enforce-module-boundaries': 'off',
    },
  },
  {
    files: [
      '**/*.ts',
      '**/*.tsx',
      '**/*.cts',
      '**/*.mts',
      '**/*.js',
      '**/*.jsx',
      '**/*.cjs',
      '**/*.mjs',
    ],
    rules: {
      'no-restricted-imports': ['error', importBans],
      // no-restricted-imports reads only import and export declarations.
      'no-restricted-syntax': ['error', ...syntaxBans],
    },
  },
  {
    // Shipped code has no CommonJS resolution or loading. This entry restates
    // the bans, because a later config replaces the rules' options.
    files: ['packages/*/src/**/*.{ts,tsx,mts,cts,js,mjs,cjs}'],
    ignores: ['**/*.test.*'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...importBans.paths,
            ...['node:module', 'module'].map((name) => ({
              name,
              importNames: ['createRequire'],
              message: commonJsMessage,
            })),
          ],
          patterns: importBans.patterns,
        },
      ],
      'no-restricted-syntax': [
        'error',
        ...syntaxBans,
        {
          selector:
            "MemberExpression[object.name='require'][property.name='resolve']",
          message: commonJsMessage,
        },
      ],
    },
  },
  {
    // A test imports what the package exports, by its package specifier: a
    // class with #private fields from source and the same class from dist are
    // two incompatible types (AGENTS.md 'Test Import Rules'). This entry
    // restates the import bans, because a later config replaces the rule's
    // options.
    files: ['**/*.test.ts', '**/*.test.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: importBans.paths,
          patterns: [
            ...importBans.patterns,
            {
              regex: '^\\.\\.?/',
              message:
                "Import the package by its module specifier ('@sdk-it/<name>' or an exported subpath), not by a relative path.",
            },
          ],
        },
      ],
    },
  },
  {
    // Ezz 2026-12-04: exempt for now; @sdk-it/core is to be named for its concept and split (zukhruf #7248).
    files: ['packages/core/package.json'],
    rules: { 'manifest/no-grab-bag-package': 'off' },
  },
];

export default [
  ...sharedConfig,
  ...defineConfig({
    // These fixes give APIs that some browsers do not have, such as Error.isError.
    // So browser code stays out:
    // - @sdk-it/runtime: every generated TypeScript SDK embeds its source
    //   (esbuild.config.mjs of @sdk-it/typescript), and an SDK can run in a browser.
    // - The core and spec files in the browser bundle of @sdk-it/apiref.
    //   tools/check-browser-bundle-lint.mjs fails when this list misses one.
    // @sdk-it/apiref itself is a browser app. Its config takes sharedConfig.
    ignores: [
      'packages/runtime/**',
      'packages/core/src/lib/json-pointer.ts',
      'packages/core/src/lib/ref.ts',
      'packages/core/src/lib/utils.ts',
      'packages/spec/src/lib/is-primitive-schema.ts',
      'packages/spec/src/lib/is.ts',
    ],
    plugins: { 'modern-node': modernNode },
    extends: ['modern-node/recommended'],
  }),
  {
    // Typed rules read types from TypeScript 7.1 (@typescript/native) over
    // IPC, as the packages compile, while the root typescript stays TS 6 for
    // Nx. Probed 2026-12-18: the same 79 findings as the TS 6 backend on 420
    // files. typescript-eslint marks the option experimental (#12803).
    // apiref's own config does not take it.
    files: ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'],
    languageOptions: {
      parserOptions: { projectService: { EXPERIMENTAL_backend: 'tsgo' } },
    },
  },
];
