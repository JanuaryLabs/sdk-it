import { isJsonObject } from '@sdk-it/spec/json.js';

/** A package.json. Only its form is checked: a reader checks the field it reads. */
export type PackageManifest = Record<string, unknown>;

/** The package.json at `path`, from its text. The CLI writes the file back, so any other JSON value is refused. */
export function parseManifest(source: string, path: string): PackageManifest {
  const manifest: unknown = JSON.parse(source);
  if (!isJsonObject(manifest) || Array.isArray(manifest)) {
    throw new Error(
      `Expected ${path} to hold a JSON object, got ${JSON.stringify(manifest)}.`,
    );
  }
  return manifest;
}
