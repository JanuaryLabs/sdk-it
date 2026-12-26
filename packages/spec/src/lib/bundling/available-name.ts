import { isBlank } from '../json.ts';

/** `candidate`, or `candidate` with the first number from 2 that no key of `taken` has. */
export function availableName(
  taken: Record<string, unknown>,
  candidate: string,
): string {
  let name = candidate;
  let suffix = 2;
  while (!isBlank(taken[name])) {
    name = `${candidate}${suffix++}`;
  }
  return name;
}
