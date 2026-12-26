import { ErrGroup } from '@zukhruf/async';
import { isErrno } from '@zukhruf/fs';
import { readFile, unlink } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { debuglog } from 'node:util';

import {
  type Writer,
  addLeadingSlash,
  readFolder,
} from '@sdk-it/core/file-system.js';

import { DocumentParseError } from './documents/errors.ts';
import { isJsonObject } from './json.ts';

const log = debuglog('sdk-it:metadata');

interface Metadata {
  generatedFiles: string[];
  userFiles: string[];
}

export async function readWriteMetadata(
  output: string,
  files: string[],
  writer: Writer,
): Promise<Metadata> {
  const { userFiles, ...rest } = await readMetadata(
    join(output, 'metadata.json'),
  );
  const metadata: Metadata = { ...rest, generatedFiles: files, userFiles };
  await writer(output, {
    'metadata.json': JSON.stringify(metadata, null, 2),
  });
  return metadata;
}

/**
 * The user edits metadata.json, and `cleanFiles` deletes every file that
 * `userFiles` does not keep. So a file that does not say which files are the
 * user's is refused: the default list in its place would delete them.
 */
async function readMetadata(
  path: string,
): Promise<Pick<Metadata, 'userFiles'>> {
  const content = await readJson(path);
  if (!isJsonObject(content) || Array.isArray(content)) {
    throw unreadable(
      path,
      `expected a JSON object, got ${JSON.stringify(content)}`,
    );
  }
  const { userFiles = ['/dist/**', '/build/**', '/readme.md'], ...rest } =
    content;
  if (!isGlobList(userFiles)) {
    throw unreadable(
      path,
      `expected userFiles to be a list of glob strings, such as ["/custom/**"], got ${JSON.stringify(userFiles)}`,
    );
  }
  return { ...rest, userFiles };
}

async function readJson(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, 'utf-8');
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return {};
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw unreadable(path, `expected JSON, but ${String(error)}`, {
      cause: error,
    });
  }
}

function isGlobList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((glob) => typeof glob === 'string' && glob !== '')
  );
}

function unreadable(path: string, problem: string, options?: ErrorOptions) {
  return new DocumentParseError(pathToFileURL(path), {
    cause: new Error(
      `${problem}. No file was deleted and metadata.json was not changed.`,
      options,
    ),
  });
}

/**
 * Must run this file before writing the index files
 * otherwise the index.ts file will have have references to files
 * that are deleted (old, non used generated files)
 * @param metadata
 * @param output
 */
export async function cleanFiles(
  metadata: Partial<Metadata>,
  output: string,
  alwaysAvailableFiles: string[] = [],
): Promise<void> {
  const { default: micromatch } = await import('micromatch');
  const generated = metadata.generatedFiles ?? [];
  const user = metadata.userFiles ?? [];
  const keep = [...generated, ...user, ...alwaysAvailableFiles];
  const actualFiles = (await readFolder(output, true)).map(addLeadingSlash);
  const filesToDelete = [
    ...new Set(
      actualFiles.filter(
        (file) =>
          !micromatch.isMatch(file, keep, { cwd: join(process.cwd(), output) }),
      ),
    ),
  ];
  await ErrGroup.map(
    filesToDelete,
    { limit: availableParallelism(), signal: undefined },
    async (file) => {
      const filePath = join(output, file);
      try {
        await unlink(filePath);
        log(`Deleted file: ${filePath}`);
      } catch (error: unknown) {
        if (isErrno(error, 'ENOENT')) {
          log(`File already deleted or doesn't exist: ${filePath}`);
        } else {
          throw error;
        }
      }
    },
  );
}
