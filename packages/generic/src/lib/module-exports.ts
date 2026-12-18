import { SymbolFlags, type Symbol as TsSymbol } from '@typescript/native/sync';

import type { ModuleExportDeclaration } from '@sdk-it/core';
import type { ModuleExportResolver } from '@sdk-it/core/deriver.js';
import type { AnalysisProject } from '@sdk-it/core/program.js';

/**
 * Resolves a module export as the app itself would import it: the project
 * resolves the specifier from the tsconfig's folder with the program's
 * compiler options, its custom conditions included. So an export is found
 * whether the app's source imports its module, a package the app uses does (a
 * Hono subclass, a re-export in a package that ships only declarations), or
 * nothing names it.
 */
export class ModuleExports implements ModuleExportResolver {
  readonly #project: AnalysisProject;

  constructor(project: AnalysisProject) {
    this.#project = project;
  }

  /**
   * The declaration `name` of `module` resolves to. A module the program does
   * not load has none: no value of the app can be one of its exports.
   */
  resolve({ module, name }: ModuleExportDeclaration): TsSymbol | undefined {
    const { checker } = this.#project;
    const sourceFile = this.#project.resolveModule(module);
    const moduleSymbol = sourceFile && checker.getSymbolAtLocation(sourceFile);
    const member =
      moduleSymbol && checker.getMemberInModuleExports(moduleSymbol, name);
    return member && member.flags & SymbolFlags.Alias
      ? checker.getAliasedSymbol(member)
      : member;
  }
}
