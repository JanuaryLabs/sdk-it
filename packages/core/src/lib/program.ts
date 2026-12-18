import type { SourceFile } from '@typescript/native/ast';
import {
  API,
  type Checker,
  type CompilerOptions,
  type Diagnostic,
  type ModuleResolver,
  type Program,
  type ProjectReference,
  type Snapshot,
  type SyntheticProjectId,
  formatDiagnosticsWithColorAndContext,
} from '@typescript/native/sync';
import { isErrno } from '@zukhruf/fs';
import { realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { memoizedChecker } from './memoized-checker.js';

/** A program opened to read source. It never emits. */
export type AnalysisProgram = Omit<
  Program,
  'emit' | 'emitToString' | 'getJavaScriptEmit' | 'getDeclarationEmit'
>;

export interface AnalysisProject extends Disposable {
  readonly program: AnalysisProgram;
  /** The program's checker. It answers each repeated question once. */
  readonly checker: Checker;
  /**
   * The program's source file that `specifier` names when the tsconfig's
   * folder imports it, resolved with the program's compiler options (its
   * custom conditions included) against the files the program read. None
   * when it does not resolve or the program does not load the file.
   */
  resolveModule(specifier: string): SourceFile | undefined;
}

function realTsconfigPath(tsconfigPath: string): string {
  try {
    return realpathSync(tsconfigPath);
  } catch (error) {
    // realpath names the first missing directory, not the file the caller passed.
    if (isErrno(error, 'ENOENT')) {
      throw new Error(
        `Failed to read ${tsconfigPath}: the file does not exist`,
        { cause: error },
      );
    }
    throw error;
  }
}

/** The program a tsconfig describes, as the analysis opens it. */
interface AnalysisProgramParams {
  readonly rootFiles: readonly string[];
  readonly compilerOptions: CompilerOptions;
  readonly options: { projectReferences: ProjectReference[] | undefined };
}

/**
 * Parses the tsconfig from disk. A referenced project maps to its source only
 * when its path matches the real path that module resolution reaches, so the
 * config opens by real path.
 */
function analysisProgramParams(
  api: API,
  tsconfigPath: string,
  realPath: string,
): AnalysisProgramParams {
  const parsed = api.parseConfigFile(realPath);
  if (parsed.errors.length > 0) {
    throw new Error(
      `Failed to parse ${tsconfigPath}:\n${formatDiagnosticsWithColorAndContext(parsed.errors, api)}`,
    );
  }
  return {
    rootFiles: parsed.fileNames,
    compilerOptions: {
      ...parsed.options,
      // Packages may expose their implementation for static analysis while
      // keeping ordinary consumers on declarations and compiled JavaScript.
      customConditions: [
        '@sdk-it/source',
        ...(parsed.options.customConditions ?? []),
      ],
      noEmit: true,
    },
    options: { projectReferences: parsed.projectReferences },
  };
}

/**
 * One snapshot's program as the analysis reads it, with the projects handed
 * out on it that are not disposed yet.
 */
class SnapshotProgram {
  readonly snapshot: Snapshot;
  readonly id: SyntheticProjectId;
  /** The tsconfig as it was parsed for this program. */
  readonly params: AnalysisProgramParams;
  readonly #program: AnalysisProgram;
  readonly #checker: Checker;
  readonly #resolver: ModuleResolver;
  readonly #directory: string;
  #open = 0;

  constructor(
    api: API,
    snapshot: Snapshot,
    id: SyntheticProjectId,
    params: AnalysisProgramParams,
    realPath: string,
  ) {
    const project = snapshot.getProject(id);
    if (project === undefined) {
      throw new Error(
        `TypeScript's snapshot of ${realPath} has no program ${id}`,
      );
    }
    this.snapshot = snapshot;
    this.id = id;
    this.params = params;
    this.#program = project.program;
    // One memo for the life of this program: a newer snapshot is a new
    // SnapshotProgram, so it never reads an answer about an older one.
    this.#checker = memoizedChecker(project.checker);
    this.#resolver = api.createModuleResolver(params.compilerOptions);
    this.#directory = dirname(realPath);
  }

  get open(): number {
    return this.#open;
  }

  /** A project on this program; `release` runs when it is disposed. */
  lease(release: () => void): AnalysisProject {
    this.#open += 1;
    return {
      program: this.#program,
      checker: this.#checker,
      resolveModule: (specifier) => this.#resolveModule(specifier),
      [Symbol.dispose]: () => {
        this.#open -= 1;
        release();
      },
    };
  }

  #resolveModule(specifier: string): SourceFile | undefined {
    const { resolvedModule } = this.#resolver.resolveModuleName(
      specifier,
      this.#directory,
      undefined,
      { snapshot: this.snapshot },
    );
    return (
      resolvedModule &&
      this.#program.getSourceFile(resolvedModule.resolvedFileName)
    );
  }

  /** Releases the resolver and the snapshot, while the process is open. */
  dispose(): void {
    // Closing the API disposed both already.
    if (this.snapshot.isDisposed()) {
      return;
    }
    this.#resolver.dispose();
    this.snapshot.dispose();
  }
}

/**
 * Opens the project a tsconfig describes for static analysis. The project owns
 * a native TypeScript process: dispose it once analysis is done. The program
 * names its files by real path, even when `tsconfigPath` goes through a symlink.
 * A host that analyzes the same project again and again keeps an
 * {@link AnalysisSources} instead.
 */
export function openAnalysisProject(tsconfigPath: string): AnalysisProject {
  using stack = new DisposableStack();
  const api = stack.use(new API());
  const realPath = realTsconfigPath(tsconfigPath);
  const params = analysisProgramParams(api, tsconfigPath, realPath);
  const snapshot = api.createSnapshot({ createPrograms: [params] });
  const [program] = snapshot.operation.createdPrograms;
  const held = new SnapshotProgram(api, snapshot, program.id, params, realPath);
  // Closing the API disposes every snapshot it created.
  const owned = stack.move();
  return held.lease(() => owned.dispose());
}

/** One tsconfig's TypeScript process and its newest snapshot. */
class AnalysisSource implements Disposable {
  readonly #api: API;
  readonly #tsconfigPath: string;
  readonly #realPath: string;
  #current: SnapshotProgram;

  /** Opens the process and the first snapshot; {@link lease} hands it out. */
  constructor(tsconfigPath: string, realPath: string) {
    using stack = new DisposableStack();
    const api = stack.use(new API());
    const params = analysisProgramParams(api, tsconfigPath, realPath);
    const snapshot = api.createSnapshot({ createPrograms: [params] });
    const [program] = snapshot.operation.createdPrograms;
    this.#current = new SnapshotProgram(
      api,
      snapshot,
      program.id,
      params,
      realPath,
    );
    this.#tsconfigPath = tsconfigPath;
    this.#realPath = realPath;
    stack.move();
    this.#api = api;
  }

  /** A new snapshot from the disk as it is now, handed out. */
  open(): AnalysisProject {
    // The tsconfig is parsed again each time: the program's root files are
    // fixed, so a file its include gains or an option it changes reaches the
    // program only when it is reconfigured.
    const params = analysisProgramParams(
      this.#api,
      this.#tsconfigPath,
      this.#realPath,
    );
    const previous = this.#current;
    // No host knows which files changed (Nx gives a sync generator no list,
    // and a dependency in node_modules changes outside every watched file),
    // so every cached file and resolution is dropped. Without ensurePrograms,
    // the project stays dirty and its program is the old one.
    this.#current = new SnapshotProgram(
      this.#api,
      previous.snapshot.update({
        fileNotifications: { invalidateAll: true },
        ...(isDeepStrictEqual(params, previous.params)
          ? {}
          : { reconfigurePrograms: [{ id: previous.id, ...params }] }),
        ensurePrograms: true,
      }),
      previous.id,
      params,
      this.#realPath,
    );
    if (previous.open === 0) {
      previous.dispose();
    }
    return this.lease();
  }

  /** The newest snapshot's project, as it is. */
  lease(): AnalysisProject {
    const held = this.#current;
    return held.lease(() => {
      // A newer snapshot replaced this one, and no analysis reads it any more.
      if (held.open === 0 && held !== this.#current) {
        held.dispose();
      }
    });
  }

  [Symbol.dispose](): void {
    // Closing the API disposes every snapshot it created.
    this.#api[Symbol.dispose]();
  }
}

/**
 * The projects a long-lived host analyzes again and again: one native
 * TypeScript process and snapshot for each tsconfig, kept until the sources
 * are disposed. Each {@link AnalysisSources.open} reads the disk anew,
 * node_modules included, and reuses what did not change, so an analysis after
 * an edit skips the process start and the parse of unchanged files.
 */
export class AnalysisSources implements Disposable {
  readonly #sources = new Map<string, AnalysisSource>();

  /**
   * The project `tsconfigPath` describes, as the disk holds it now. Dispose it
   * once the analysis is done; the process stays open for the next one.
   */
  open(tsconfigPath: string): AnalysisProject {
    const realPath = realTsconfigPath(tsconfigPath);
    const source = this.#sources.get(realPath);
    if (source !== undefined) {
      return source.open();
    }
    // A source that was just opened read the disk already.
    const created = new AnalysisSource(tsconfigPath, realPath);
    this.#sources.set(realPath, created);
    return created.lease();
  }

  /** Closes every TypeScript process; a later {@link open} starts a new one. */
  [Symbol.dispose](): void {
    for (const source of this.#sources.values()) {
      source[Symbol.dispose]();
    }
    this.#sources.clear();
  }
}

/** The diagnostics a compile reports before it emits. */
export function preEmitDiagnostics(
  program: AnalysisProgram,
): readonly Diagnostic[] {
  // Global diagnostics already carry the config file and options diagnostics,
  // and semantic diagnostics the binder's, so none is requested separately.
  return [
    ...program.getGlobalDiagnostics(),
    ...program.getSyntacticDiagnostics(),
    ...program.getSemanticDiagnostics(),
    ...(program.getCompilerOptions().declaration
      ? program.getDeclarationDiagnostics()
      : []),
  ];
}

/**
 * TypeScript's declaration-file name rule (`.d.ts`, `.d.mts`, `.d.cts`, and
 * `.d.<ext>.ts`); the 7.1 API exports no such predicate.
 */
function isDeclarationFileName(fileName: string): boolean {
  return /\.d\.(?:[mc]?ts|[^/]*\.ts)$/.test(fileName);
}

/**
 * The program's source files, declaration files excluded. Each fetch is a
 * round trip to the compiler process, so declaration files are skipped by name.
 */
export function* sourceFiles(program: AnalysisProgram): Generator<SourceFile> {
  for (const fileName of program.getSourceFileNames()) {
    if (isDeclarationFileName(fileName)) {
      continue;
    }
    const sourceFile = program.getSourceFile(fileName);
    if (sourceFile) {
      yield sourceFile;
    }
  }
}
