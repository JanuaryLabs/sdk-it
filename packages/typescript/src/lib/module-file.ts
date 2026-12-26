import { hash } from 'node:crypto';
import { spinalcase } from 'stringcase';

/**
 * The length past which a module's file name is cut and hashed, so the file
 * and its atomic write's temporary name fit a file system's 255-byte limit
 * whatever the length of the component key it is named for.
 */
const maxFileNameLength = 64;

/** The name of a folder's barrel, and the device names, which Windows gives no file whatever its extension; in lower case, as spinalcase writes a name. */
const reservedFileName = /^(?:index|con|prn|aux|nul|(?:com|lpt)[1-9¹²³])$/;

/**
 * The file name (without extension) of a generated module. A module with a
 * reserved name gets a trailing `-`, the way spinalcase renders the namer's
 * trailing `_`. A name past maxFileNameLength is cut at a word and ends with 8
 * hex characters of sha256 of the name, as @sdk-it/core cuts a component name
 * (docs/copied-from-core.md). So does a name that holds a character other than
 * a letter, a digit, `-`, `_`, `$` and `+`: that character becomes `-`, because
 * an import names the file inside quotes and a `/` would make a folder.
 */
export function moduleFileName(name: string): string {
  const spinal = spinalcase(name);
  const file = spinal.replaceAll(/[^\p{L}\p{M}\p{N}$_+-]+/gu, '-');
  if (file !== spinal || file.length > maxFileNameLength) {
    const digest = hash('sha256', name).slice(0, 8);
    const room = maxFileNameLength - digest.length - 1;
    const cut = file.lastIndexOf('-', room);
    return `${file.slice(0, cut > 0 ? cut : room)}-${digest}`;
  }
  return reservedFileName.test(file) ? `${file}-` : file;
}
