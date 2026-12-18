import type { OperationEntry } from '@sdk-it/spec';

export type SnippetLanguage = 'TypeScript' | 'CURL';

export type Snippet = {
  language: SnippetLanguage;
  code: string;
};

export type AugmentedOperation = OperationEntry & {
  snippets: Snippet[];
};
