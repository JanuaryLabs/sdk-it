export type MakeImportFn = (moduleSpecifier: string) => string;

/** The names that `statements`, import statements of a generated file, bind in it. */
export function importedNames(statements: readonly string[]): string[] {
  return statements.flatMap((statement) =>
    statement
      .slice('import '.length, statement.lastIndexOf(' from '))
      .replaceAll(/[{}]/g, '')
      .split(',')
      .flatMap((binding) => binding.trim().split(' ').slice(-1)),
  );
}
