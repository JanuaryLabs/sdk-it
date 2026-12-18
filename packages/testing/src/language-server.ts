import { Command } from '@zukhruf/process';
import { basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  NotificationType,
  NotificationType0,
  RequestType,
  RequestType0,
  StreamMessageReader,
  StreamMessageWriter,
  createMessageConnection,
} from 'vscode-jsonrpc/node';

import { tscPath } from './tsc.ts';

// Both src/ and dist/ of this package sit three folders below the repository root.
const repository = fileURLToPath(new URL('../../../', import.meta.url));

export interface Position {
  line: number;
  character: number;
}

export interface Range {
  start: Position;
  end: Position;
}

export interface Location {
  uri: string;
  range: Range;
}

export interface Diagnostic {
  range: Range;
  code: number;
  message: string;
}

/** The client asks for markdown, so a hover's contents is one markup value. */
export interface Hover {
  contents: { kind: 'markdown' | 'plaintext'; value: string };
}

interface TextDocumentPositionParams {
  textDocument: { uri: string };
  position: Position;
}

const initialize = new RequestType<object, object, void>('initialize');
const initialized = new NotificationType<object>('initialized');
const configuration = new RequestType<{ items: object[] }, null[], void>(
  'workspace/configuration',
);
const didOpen = new NotificationType<{
  textDocument: {
    uri: string;
    languageId: string;
    version: number;
    text: string;
  };
}>('textDocument/didOpen');
const diagnostic = new RequestType<
  { textDocument: { uri: string } },
  { items: Diagnostic[] },
  void
>('textDocument/diagnostic');
const definition = new RequestType<
  TextDocumentPositionParams,
  Location[],
  void
>('textDocument/definition');
const hover = new RequestType<TextDocumentPositionParams, Hover | null, void>(
  'textDocument/hover',
);
const shutdown = new RequestType0<null, void>('shutdown');
const exit = new NotificationType0('exit');

export interface LanguageServerOptions {
  /**
   * Run the tsconfig's content mappers. TypeScript 7.1 loads a content mapper
   * only from a node_modules inside an open folder (TS18124), so the editor
   * also opens the repository root.
   */
  contentMappers?: boolean;
}

/** A TypeScript 7.1 language server; each method takes a file's path. */
export interface LanguageServer extends AsyncDisposable {
  open(path: string, text: string): Promise<void>;
  diagnostics(path: string): Promise<Diagnostic[]>;
  definition(path: string, position: Position): Promise<Location[]>;
  hover(path: string, position: Position): Promise<Hover | null>;
}

/**
 * Starts TypeScript 7.1's `tsc --lsp --stdio` with `folder` open, as an editor
 * does: `initialize`, then `initialized`. Disposal sends `shutdown` and `exit`,
 * then stops the process.
 */
export async function startLanguageServer(
  folder: string,
  { contentMappers = false }: LanguageServerOptions = {},
): Promise<LanguageServer> {
  await using pending = new AsyncDisposableStack();
  const server = pending.use(
    await new Command(process.execPath, [tscPath(), '--lsp', '--stdio'], {
      env: process.env,
      clock: globalThis,
      cwd: folder,
    }).start({ stdout: 'stream' }),
  );
  const connection = createMessageConnection(
    new StreamMessageReader(server.stdout),
    new StreamMessageWriter(server.stdin),
  );
  pending.defer(() => connection.dispose());
  connection.onRequest(configuration, ({ items }) => items.map(() => null));
  connection.listen();
  const folders = contentMappers ? [folder, repository] : [folder];
  await connection.sendRequest(initialize, {
    processId: process.pid,
    rootUri: pathToFileURL(folder).href,
    workspaceFolders: folders.map((path) => ({
      uri: pathToFileURL(path).href,
      name: basename(path),
    })),
    initializationOptions: { runExternalCode: contentMappers },
    capabilities: {
      textDocument: {
        definition: { linkSupport: false },
        diagnostic: {},
        hover: { contentFormat: ['markdown'] },
      },
    },
  });
  await connection.sendNotification(initialized, {});
  const textDocument = (path: string) => ({ uri: pathToFileURL(path).href });
  const opened = pending.move();
  return {
    open: (path, text) =>
      connection.sendNotification(didOpen, {
        textDocument: {
          ...textDocument(path),
          languageId: 'typescript',
          version: 1,
          text,
        },
      }),
    diagnostics: async (path) =>
      (
        await connection.sendRequest(diagnostic, {
          textDocument: textDocument(path),
        })
      ).items,
    definition: (path, position) =>
      connection.sendRequest(definition, {
        textDocument: textDocument(path),
        position,
      }),
    hover: (path, position) =>
      connection.sendRequest(hover, {
        textDocument: textDocument(path),
        position,
      }),
    async [Symbol.asyncDispose]() {
      await using _ = opened;
      await connection.sendRequest(shutdown);
      await connection.sendNotification(exit);
    },
  };
}
