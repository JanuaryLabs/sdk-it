import { test } from '@zukhruf/parameterized-test';
import assert from 'node:assert/strict';

import { openAnalysisProject } from '@sdk-it/core/program.js';
import { analyze, responseAnalyzer } from '@sdk-it/generic';
import { analysisWorkspace } from '@sdk-it/testing';

void test('a ProblemDetailsException that sets no status fails analysis, naming the throw', async () => {
  // Arrange
  await using workspace = await analysisWorkspace('problem-no-status-', {
    'route.ts': `import { validate } from '@sdk-it/hono/runtime';
import { Hono } from 'hono';

const app = new Hono();

class ProblemDetailsException extends Error {
  constructor(readonly problem: { title: string; detail: string }) {
    super(problem.title);
  }
}

/** @openapi getResource */
app.get('/resource', validate(() => ({})), (c) => {
  throw new ProblemDetailsException({ title: 'Gone', detail: 'It left' });
});
`,
  });
  using project = openAnalysisProject(workspace.tsconfig);

  // Act
  const analysis = analyze(project, { responseAnalyzer });

  // Assert
  await assert.rejects(analysis, {
    message:
      /^ProblemDetailsException \{ title: 'Gone', detail: 'It left' \} sets no status, so its response has no status code\. Give the problem details a status, such as status: 404\.\n {2}at .*route\.ts:\d+:\d+$/,
  });
});
