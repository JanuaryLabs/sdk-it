import { atomicWrite, createExclusive, isErrno } from '@zukhruf/fs';
import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import {
  dirname,
  extname,
  isAbsolute,
  join,
  normalize,
  relative,
} from 'node:path';

export async function getFile(filePath: string): Promise<string | null> {
  if (await exist(filePath)) {
    return readFile(filePath, 'utf-8');
  }
  return null;
}

/** The stat failures that mean no file is at the path. */
const absent = ['ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'ERR_INVALID_ARG_VALUE'];

export async function exist(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch (error) {
    if (absent.some((code) => isErrno(error, code))) return false;
    throw error;
  }
}

export async function readFolder(
  path: string,
  recursive = false,
): Promise<string[]> {
  if (!(await exist(path))) {
    return [];
  }
  const entries = await readdir(path, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (recursive) {
        const subFiles = await readFolder(join(path, entry.name), true);
        for (const sub of subFiles) {
          results.push(`${entry.name}/${sub}`);
        }
      }
    } else {
      results.push(entry.name);
    }
  }
  return results;
}

export type WriteContent = Record<
  string,
  null | string | { content: string; ignoreIfExists?: boolean }
>;

export type ReadFolderFn = (folder: string) => Promise<
  {
    filePath: string;
    fileName: string;
    isFolder: boolean;
    content?: string;
  }[]
>;
export type Writer = (dir: string, contents: WriteContent) => Promise<void>;

export async function writeFiles(
  dir: string,
  contents: WriteContent,
): Promise<void> {
  await Promise.all(
    Object.entries(contents).map(async ([file, content]) => {
      if (content === null) {
        return;
      }
      const filePath = isAbsolute(file) ? file : join(dir, file);
      await mkdir(dirname(filePath), { recursive: true });
      if (typeof content === 'string') {
        await atomicWrite(filePath, content, { clock: globalThis });
      } else if (content.ignoreIfExists) {
        await createExclusive(filePath, content.content, { clock: globalThis });
      } else {
        await atomicWrite(filePath, content.content, { clock: globalThis });
      }
    }),
  );
}

export async function getFolderExportsV2(
  folder: string,
  readFolder: ReadFolderFn,
  options: {
    includeExtension?: boolean;
    extensions: string;
    ignore?: (fileInfo: {
      filePath: string;
      fileName: string;
      isFolder: boolean;
    }) => boolean;
    exportSyntax: string;
  } = {
    extensions: 'ts',
    ignore: () => false,
    includeExtension: true,
    exportSyntax: 'export * from ',
  },
): Promise<string> {
  options.includeExtension ??= true;
  if (!(await exist(folder))) {
    return '';
  }
  const files = await readFolder(folder);
  const exports: string[] = [];
  for (const file of files) {
    if (options.ignore?.(file)) {
      continue;
    }
    if (file.isFolder) {
      if (await exist(`${file.filePath}/index.${options.extensions}`)) {
        exports.push(
          `${options.exportSyntax} './${file.fileName}/index${
            options.includeExtension ? `.${options.extensions}` : ''
          }';`,
        );
      }
    } else if (
      file.fileName !== `index.${options.extensions}` &&
      options.extensions.includes(getExt(file.fileName))
    ) {
      let name = options.includeExtension
        ? file.fileName
        : file.fileName.replace(extname(file.fileName), '');

      // replace $ with \ to avoid issues with import/export syntax
      name = name.replace(/\$/g, '\\$');
      exports.push(`${options.exportSyntax} './${name}';`);
    }
  }
  return exports.join('\n');
}

export const getExt = (fileName?: string): string => {
  if (!fileName) {
    return ''; // shouldn't happen as there will always be a file name
  }
  const lastDot = fileName.lastIndexOf('.');
  if (lastDot === -1) {
    return '';
  }
  const ext = fileName
    .slice(lastDot + 1)
    .split('/')
    .filter(Boolean)
    .join('');
  if (ext === fileName) {
    // files that have no extension
    return '';
  }
  return ext || 'txt';
};

export function addLeadingSlash(path: string): string {
  return normalize(join('/', path));
}

export function removeTrialingSlashes(
  path: string,
  keepLastOne = false,
): string {
  while (path.endsWith('/')) {
    path = path.slice(0, -1);
  }
  return path + (keepLastOne ? '/' : '');
}

export function isNullOrUndefined(value: any): value is undefined | null {
  return value === undefined || value === null;
}
export function notNullOrUndefined<T>(
  value: T,
): value is Exclude<T, null | undefined> {
  return !isNullOrUndefined(value);
}

export function createWriterProxy(
  writer: Writer,
  output: string,
): { writer: Writer; files: Set<string> } {
  const writtenFiles = new Set<string>();
  return {
    files: writtenFiles,
    writer: async (dir: string, contents: WriteContent) => {
      await writer(dir, contents);
      for (const file of Object.keys(contents)) {
        if (contents[file] !== null) {
          writtenFiles.add(addLeadingSlash(`${relative(output, dir)}/${file}`));
        }
      }
    },
  };
}

export async function readJson<T>(path: string): Promise<T> {
  const data = await readFile(path, 'utf-8');
  const parsed: T = JSON.parse(data);
  return parsed;
}
