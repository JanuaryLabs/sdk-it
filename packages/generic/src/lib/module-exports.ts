import {
  API,
  type Checker,
  type ModuleResolver,
  SymbolFlags,
  type Symbol as TsSymbol,
} from '@typescript/native/sync';
import { dirname } from 'node:path';

import type { ModuleExportDeclaration } from '@sdk-it/core';
import type { AnalysisProgram } from '@sdk-it/core/program.js';

/**
 * Resolves a module export as the app itself would import it: the specifier
 * is resolved from the tsconfig's folder with the program's compiler options,
 * its custom conditions included. So an export is found whether the app's
 * source imports its module, a package the app uses does (a Hono subclass, a
 * re-export in a package that ships only declarations), or nothing names it.
 * The resolver runs in a TypeScript API process of its own: dispose it.
 */
export class ModuleExports implements Disposable {
  readonly #program: AnalysisProgram;
  readonly #checker: Checker;
  readonly #directory: string;
  readonly #resolver: ModuleResolver;
  readonly #owned: DisposableStack;

  constructor(program: AnalysisProgram, checker: Checker) {
    const options = program.getCompilerOptions();
    if (options.configFilePath === undefined) {
      throw new Error(
        'The analysis program has no tsconfig, so it has no folder to resolve a module from. Open it with openAnalysisProject(tsconfigPath).',
      );
    }
    using stack = new DisposableStack();
    const api = stack.use(new API());
    this.#resolver = api.createModuleResolver(options);
    this.#program = program;
    this.#checker = checker;
    this.#directory = dirname(options.configFilePath);
    this.#owned = stack.move();
  }

  /**
   * The declaration `name` of `module` resolves to. A module the program does
   * not load has none: no value of the app can be one of its exports.
   */
  resolve({ module, name }: ModuleExportDeclaration): TsSymbol | undefined {
    const { resolvedModule } = this.#resolver.resolveModuleName(
      module,
      this.#directory,
    );
    const sourceFile =
      resolvedModule &&
      this.#program.getSourceFile(resolvedModule.resolvedFileName);
    const moduleSymbol =
      sourceFile && this.#checker.getSymbolAtLocation(sourceFile);
    const member =
      moduleSymbol &&
      this.#checker.getMemberInModuleExports(moduleSymbol, name);
    return member && member.flags & SymbolFlags.Alias
      ? this.#checker.getAliasedSymbol(member)
      : member;
  }

  [Symbol.dispose](): void {
    this.#owned.dispose();
  }
}
