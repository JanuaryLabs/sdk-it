import { hash } from 'node:crypto';
import { spinalcase } from 'stringcase';

/**
 * The length past which a module's file name is cut and hashed, so the file
 * and its atomic write's temporary name fit a file system's 255-byte limit
 * whatever the length of the component key it is named for.
 */
const maxFileNameLength = 64;

/**
 * The file name (without extension) of a generated module. A module named
 * `index` would collide with its folder's barrel, so it gets a trailing `-`,
 * the way spinalcase renders the namer's trailing `_`. A name past
 * maxFileNameLength is cut at a word and ends with 8 hex characters of
 * sha256 of the name, as @sdk-it/core cuts a component name
 * (docs/copied-from-core.md).
 */
export function moduleFileName(name: string): string {
  const file = spinalcase(name);
  if (file.length > maxFileNameLength) {
    const digest = hash('sha256', name).slice(0, 8);
    const room = maxFileNameLength - digest.length - 1;
    const cut = file.lastIndexOf('-', room);
    return `${file.slice(0, cut > 0 ? cut : room)}-${digest}`;
  }
  return file === 'index' ? 'index-' : file;
}
