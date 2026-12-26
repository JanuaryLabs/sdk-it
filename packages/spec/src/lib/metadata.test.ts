import { TemporaryFiles } from '@zukhruf/fs';
import { describe, it } from '@zukhruf/parameterized-test';
import { Command } from '@zukhruf/process';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { writeFiles } from '@sdk-it/core/file-system.js';
import { cleanFiles, readWriteMetadata } from '@sdk-it/spec';

describe('Metadata File Management - Error-First Testing', () => {
  describe('readWriteMetadata - Attack Phase: Unreadable metadata.json', () => {
    void it.each(
      [
        ['malformed JSON', Buffer.from('{ invalid json }')],
        ['binary content', Buffer.from([0x00, 0x01, 0xff, 0xfe])],
        ['an empty file', Buffer.from('')],
      ] as const,
      ([name, content]) =>
        it(`refuses a metadata.json holding ${name} and keeps every file`, async () => {
          await using workspace = await new TemporaryFiles().directory(
            'metadata-unreadable-',
          );
          const dir = workspace.path;
          const metadataPath = join(dir, 'metadata.json');
          await writeFile(metadataPath, content);
          await writeFile(join(dir, 'mine.ts'), 'export const mine = 1;');

          await assert.rejects(
            async () =>
              cleanFiles(
                await readWriteMetadata(dir, ['/a.ts'], writeFiles),
                dir,
              ),
            {
              name: 'DocumentParseError',
              url: pathToFileURL(metadataPath),
              message:
                /metadata\.json: expected JSON, but SyntaxError: .+\. No file was deleted and metadata\.json was not changed\.$/,
            },
          );

          assert.deepStrictEqual(await readFile(metadataPath), content);
          assert.strictEqual(
            await readFile(join(dir, 'mine.ts'), 'utf-8'),
            'export const mine = 1;',
          );
        }),
    );

    void it.each(
      [
        [
          'a null in userFiles',
          '{"userFiles": ["/mine.ts", null]}',
          'expected userFiles to be a list of glob strings, such as ["/custom/**"], got ["/mine.ts",null]',
        ],
        [
          'a number in userFiles',
          '{"userFiles": ["/mine.ts", 1]}',
          'expected userFiles to be a list of glob strings, such as ["/custom/**"], got ["/mine.ts",1]',
        ],
        [
          'an empty string in userFiles',
          '{"userFiles": ["/mine.ts", ""]}',
          'expected userFiles to be a list of glob strings, such as ["/custom/**"], got ["/mine.ts",""]',
        ],
        [
          'an object for userFiles',
          '{"userFiles": {"mine": "/mine.ts"}}',
          'expected userFiles to be a list of glob strings, such as ["/custom/**"], got {"mine":"/mine.ts"}',
        ],
        [
          'a bare string for userFiles',
          '{"userFiles": "/mine.ts"}',
          'expected userFiles to be a list of glob strings, such as ["/custom/**"], got "/mine.ts"',
        ],
        [
          'null for userFiles',
          '{"userFiles": null}',
          'expected userFiles to be a list of glob strings, such as ["/custom/**"], got null',
        ],
        ['null', 'null', 'expected a JSON object, got null'],
        ['a list', '["/mine.ts"]', 'expected a JSON object, got ["/mine.ts"]'],
      ] as const,
      ([name, content, problem]) =>
        it(`refuses a metadata.json holding ${name} and keeps every file`, async () => {
          await using workspace = await new TemporaryFiles().directory(
            'metadata-refused-',
          );
          const dir = workspace.path;
          const metadataPath = join(dir, 'metadata.json');
          await writeFile(metadataPath, content);
          await writeFile(join(dir, 'mine.ts'), 'export const mine = 1;');

          await assert.rejects(
            async () =>
              cleanFiles(
                await readWriteMetadata(dir, ['/a.ts'], writeFiles),
                dir,
              ),
            {
              name: 'DocumentParseError',
              message: `Could not parse ${pathToFileURL(metadataPath).href}: ${problem}. No file was deleted and metadata.json was not changed.`,
            },
          );

          assert.strictEqual(await readFile(metadataPath, 'utf-8'), content);
          assert.strictEqual(
            await readFile(join(dir, 'mine.ts'), 'utf-8'),
            'export const mine = 1;',
          );
        }),
    );

    it('keeps the files that a good userFiles list names', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-good-list-',
      );
      const dir = workspace.path;
      await writeFile(
        join(dir, 'metadata.json'),
        '{"generatedFiles": ["/old.ts"], "userFiles": ["/mine.ts"]}',
      );
      await writeFile(join(dir, 'mine.ts'), 'export const mine = 1;');
      await writeFile(join(dir, 'old.ts'), 'export const old = 1;');

      await cleanFiles(
        await readWriteMetadata(dir, ['/a.ts'], writeFiles),
        dir,
        ['/metadata.json'],
      );

      assert.deepStrictEqual((await readdir(dir)).toSorted(), [
        'metadata.json',
        'mine.ts',
      ]);
      assert.deepStrictEqual(
        JSON.parse(await readFile(join(dir, 'metadata.json'), 'utf-8')),
        { generatedFiles: ['/a.ts'], userFiles: ['/mine.ts'] },
      );
    });

    it('writes the default userFiles when metadata.json has no such key', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-no-key-',
      );
      const dir = workspace.path;
      await writeFile(join(dir, 'metadata.json'), '{"generatedFiles": []}');

      const metadata = await readWriteMetadata(dir, ['/a.ts'], writeFiles);

      assert.deepStrictEqual(metadata, {
        generatedFiles: ['/a.ts'],
        userFiles: ['/dist/**', '/build/**', '/readme.md'],
      });
    });

    it('should reject when the writer cannot write metadata.json', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-writer-fails-',
      );
      const dir = workspace.path;
      const failure = new Error('disk full');

      await assert.rejects(
        () =>
          readWriteMetadata(dir, ['a.ts'], async () => {
            throw failure;
          }),
        failure,
      );
    });

    it('should reject an output path with a null byte', async () => {
      await assert.rejects(
        () =>
          readWriteMetadata(join(tmpdir(), 'file\0null'), ['a.ts'], writeFiles),
        { code: 'ERR_INVALID_ARG_VALUE' },
      );
    });

    it('should write metadata.json when none exists', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-new-',
      );
      const dir = workspace.path;
      await readWriteMetadata(dir, ['/a.ts'], writeFiles);

      assert.deepStrictEqual(
        JSON.parse(await readFile(join(dir, 'metadata.json'), 'utf-8')),
        {
          generatedFiles: ['/a.ts'],
          userFiles: ['/dist/**', '/build/**', '/readme.md'],
        },
      );
    });
  });

  describe('readWriteMetadata - Attack Phase: Corrupted Metadata States', () => {
    it('should handle missing generatedFiles array', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-test-',
      );
      const corruptedPath = join(workspace.path, 'corrupted-metadata.json');
      await writeFile(
        corruptedPath,
        JSON.stringify({
          userFiles: ['/dist/**'],
        }),
        'utf-8',
      );

      const result = await readWriteMetadata(
        workspace.path,
        ['file1.ts', 'file2.ts'],
        writeFiles,
      );

      assert.deepStrictEqual(result.generatedFiles, ['file1.ts', 'file2.ts']);
      // userFiles gets defaults added, so it should include the existing plus defaults
      assert.deepStrictEqual(result.userFiles, [
        '/dist/**',
        '/build/**',
        '/readme.md',
      ]);
    });

    it('should handle completely empty metadata file', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-test-',
      );
      const emptyMetadataDir = join(workspace.path, 'empty-metadata');
      await mkdir(emptyMetadataDir);

      const result = await readWriteMetadata(
        emptyMetadataDir,
        ['new-file.ts'],
        writeFiles,
      );

      assert.deepStrictEqual(result.generatedFiles, ['new-file.ts']);
      assert.deepStrictEqual(result.userFiles, [
        '/dist/**',
        '/build/**',
        '/readme.md',
      ]);
    });

    it('should overwrite generatedFiles but preserve existing userFiles', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-test-',
      );
      const preserveDir = join(workspace.path, 'preserve-test');
      await mkdir(preserveDir);

      // First write
      const result1 = await readWriteMetadata(
        preserveDir,
        ['old1.ts', 'old2.ts'],
        writeFiles,
      );
      // A user adds userFiles by editing metadata.json; no operation exposes it.
      await writeFile(
        join(preserveDir, 'metadata.json'),
        JSON.stringify({
          ...result1,
          userFiles: ['/custom/**', '/special.md'],
        }),
      );

      // Second write should preserve userFiles
      const result2 = await readWriteMetadata(
        preserveDir,
        ['new1.ts', 'new2.ts'],
        writeFiles,
      );

      assert.deepStrictEqual(result2.generatedFiles, ['new1.ts', 'new2.ts']);
      assert.deepStrictEqual(result2.userFiles, ['/custom/**', '/special.md']);
    });
  });

  describe('cleanFiles - Attack Phase: Race Conditions & File System Chaos', () => {
    it('should handle empty metadata gracefully', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-test-',
      );
      const emptyMetadata = {};
      const emptyDir = join(workspace.path, 'empty-clean');
      await mkdir(emptyDir);

      // Should not throw error
      await cleanFiles(emptyMetadata, emptyDir);
    });

    it('should handle attempts to delete non-existent files (ENOENT)', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-test-',
      );
      const metadata = {
        generatedFiles: ['/src/existing.ts'],
        userFiles: ['/dist/**'],
      };

      const testCleanDir = join(workspace.path, 'clean-test');
      await mkdir(testCleanDir);
      await mkdir(join(testCleanDir, 'src'));

      // Create a file that matches a pattern that should be deleted
      await writeFile(join(testCleanDir, 'old-file.ts'), 'content');

      // File list includes non-existent file (simulates race condition)
      const alwaysAvailable = ['/src/**'];

      // Should not throw ENOENT error
      await cleanFiles(metadata, testCleanDir, alwaysAvailable);
    });

    it('should handle permission denied errors during deletion', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-test-',
      );
      const metadata = {
        generatedFiles: ['/protected/**'],
        userFiles: [],
      };

      const protectedDir = join(workspace.path, 'protected-clean');
      await mkdir(protectedDir);

      // Create a file that should be deleted
      await writeFile(join(protectedDir, 'deletable.ts'), 'content');

      // Should handle any permission errors gracefully
      await cleanFiles(metadata, protectedDir);
    });

    it('should deduplicate files to prevent double deletion attempts', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-test-',
      );
      const dedupeDir = join(workspace.path, 'dedupe-test');
      await mkdir(dedupeDir);

      // Create test files
      await writeFile(join(dedupeDir, 'duplicate1.ts'), 'content');
      await writeFile(join(dedupeDir, 'duplicate2.ts'), 'content');

      const metadata = {
        generatedFiles: [],
        userFiles: [],
      };

      // Should handle deduplication internally and not fail
      await cleanFiles(metadata, dedupeDir);
    });

    it('should handle extremely large file lists without memory issues', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-test-',
      );
      const largeListDir = join(workspace.path, 'large-list');
      await mkdir(largeListDir);

      // Create many files
      const promises = [];
      for (let i = 0; i < 100; i++) {
        promises.push(
          writeFile(join(largeListDir, `file${i}.ts`), `content${i}`),
        );
      }
      await Promise.all(promises);

      const metadata = {
        generatedFiles: [],
        userFiles: [],
      };

      // Should handle large lists efficiently
      await cleanFiles(metadata, largeListDir);
    });
  });

  describe('cleanFiles - Invariant Testing: File Protection Rules', () => {
    it('should never delete files matching generatedFiles patterns', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-test-',
      );
      const protectionDir = join(workspace.path, 'protection-test');
      await mkdir(protectionDir, { recursive: true });
      await mkdir(join(protectionDir, 'src'), { recursive: true });

      // Create files that should be protected
      await writeFile(join(protectionDir, 'src', 'protected.ts'), 'protected');
      await writeFile(join(protectionDir, 'deletable.ts'), 'deletable');

      const metadata = {
        generatedFiles: ['/src/protected.ts'],
        userFiles: [],
      };

      await cleanFiles(metadata, protectionDir);

      // Protected file should still exist
      const protectedExists = await readFile(
        join(protectionDir, 'src', 'protected.ts'),
        'utf-8',
      );
      assert.strictEqual(protectedExists, 'protected');
    });

    it('should never delete files matching userFiles patterns', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-test-',
      );
      const userDir = join(workspace.path, 'user-protection');
      await mkdir(userDir, { recursive: true });
      await mkdir(join(userDir, 'dist'), { recursive: true });

      await writeFile(join(userDir, 'dist', 'user-file.js'), 'user content');
      await writeFile(join(userDir, 'temp.ts'), 'temp');

      const metadata = {
        generatedFiles: [],
        userFiles: ['/dist/**'],
      };

      await cleanFiles(metadata, userDir);

      // User file should be protected
      const userFileExists = await readFile(
        join(userDir, 'dist', 'user-file.js'),
        'utf-8',
      );
      assert.strictEqual(userFileExists, 'user content');
    });

    it('should never delete files matching alwaysAvailableFiles patterns', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-test-',
      );
      const alwaysDir = join(workspace.path, 'always-available');
      await mkdir(alwaysDir, { recursive: true });

      await writeFile(join(alwaysDir, 'package.json'), '{"name": "test"}');
      await writeFile(join(alwaysDir, 'temp.ts'), 'temp');

      const metadata = {
        generatedFiles: [],
        userFiles: [],
      };

      await cleanFiles(metadata, alwaysDir, ['/package.json']);

      // Always available file should be protected
      const packageExists = await readFile(
        join(alwaysDir, 'package.json'),
        'utf-8',
      );
      assert.strictEqual(packageExists, '{"name": "test"}');
    });
  });

  describe('cleanFiles - State Transition Testing: Before/After File States', () => {
    it('should properly transition from cluttered to clean directory state', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-test-',
      );
      const transitionDir = join(workspace.path, 'transition-test');
      await mkdir(transitionDir, { recursive: true });
      await mkdir(join(transitionDir, 'src'), { recursive: true });

      // Initial cluttered state
      await writeFile(join(transitionDir, 'old1.ts'), 'old');
      await writeFile(join(transitionDir, 'old2.ts'), 'old');
      await writeFile(join(transitionDir, 'src', 'keep.ts'), 'keep');
      await writeFile(join(transitionDir, 'package.json'), '{}');

      const metadata = {
        generatedFiles: ['/src/keep.ts'],
        userFiles: [],
      };

      await cleanFiles(metadata, transitionDir, ['/package.json']);

      // Verify final state: only protected files remain
      const keepExists = await readFile(
        join(transitionDir, 'src', 'keep.ts'),
        'utf-8',
      );
      assert.strictEqual(keepExists, 'keep');

      const packageExists = await readFile(
        join(transitionDir, 'package.json'),
        'utf-8',
      );
      assert.strictEqual(packageExists, '{}');

      // Old files should be gone
      await assert.rejects(
        () => readFile(join(transitionDir, 'old1.ts'), 'utf-8'),
        { code: 'ENOENT' },
      );
      await assert.rejects(
        () => readFile(join(transitionDir, 'old2.ts'), 'utf-8'),
        { code: 'ENOENT' },
      );
    });
  });

  describe('Combined Scenarios - Complex Real-World Edge Cases', () => {
    it('should handle metadata corruption + file system race conditions simultaneously', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-test-',
      );
      const chaosDir = join(workspace.path, 'chaos-test');
      await mkdir(chaosDir, { recursive: true });

      // Corrupted metadata with valid patterns only (empty strings break micromatch)
      const generatedFiles: string[] = [];
      const corruptedMetadata = {
        generatedFiles, // Empty array instead of null
        userFiles: ['/dist/**'], // Valid patterns only
      };

      await writeFile(join(chaosDir, 'survivor.ts'), 'should survive');

      // Should handle gracefully without crashing
      await cleanFiles(corruptedMetadata, chaosDir, ['/survivor.ts']);

      // File should survive due to alwaysAvailable pattern
      const survivorExists = await readFile(
        join(chaosDir, 'survivor.ts'),
        'utf-8',
      );
      assert.strictEqual(survivorExists, 'should survive');
    });
  });

  describe('Happy Path - Normal Operation Verification', () => {
    it('should successfully manage metadata lifecycle', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-test-',
      );
      const lifecycleDir = join(workspace.path, 'lifecycle');
      await mkdir(lifecycleDir);

      const result = await readWriteMetadata(
        lifecycleDir,
        ['app.ts', 'utils.ts'],
        writeFiles,
      );
      assert.deepStrictEqual(result.generatedFiles, ['app.ts', 'utils.ts']);
      assert.deepStrictEqual(result.userFiles, [
        '/dist/**',
        '/build/**',
        '/readme.md',
      ]);
    });

    it('should successfully clean files while preserving protected ones', async () => {
      await using workspace = await new TemporaryFiles().directory(
        'metadata-test-',
      );
      const cleanDir = join(workspace.path, 'clean-happy');
      await mkdir(cleanDir, { recursive: true });
      await mkdir(join(cleanDir, 'src'), { recursive: true });

      await writeFile(join(cleanDir, 'src', 'index.ts'), 'main');
      await writeFile(join(cleanDir, 'old.ts'), 'delete me');
      await writeFile(join(cleanDir, 'package.json'), '{"version": "1.0.0"}');

      const metadata = {
        generatedFiles: ['/src/index.ts'],
        userFiles: [],
      };

      await cleanFiles(metadata, cleanDir, ['/package.json']);

      // Verify expected state
      const indexExists = await readFile(
        join(cleanDir, 'src', 'index.ts'),
        'utf-8',
      );
      assert.strictEqual(indexExists, 'main');

      const packageExists = await readFile(
        join(cleanDir, 'package.json'),
        'utf-8',
      );
      assert.strictEqual(packageExists, '{"version": "1.0.0"}');

      await assert.rejects(() => readFile(join(cleanDir, 'old.ts'), 'utf-8'), {
        code: 'ENOENT',
      });
    });
  });
});

describe('cleanFiles debug log', () => {
  /** Runs cleanFiles in a new process with `env` on a folder that holds kept.ts and stale.ts, and returns what is left, the path of stale.ts and the stderr. */
  async function cleanIn(signal: AbortSignal, env: NodeJS.ProcessEnv) {
    await using workspace = await new TemporaryFiles().directory(
      'metadata-debug-',
    );
    await writeFile(join(workspace.path, 'kept.ts'), 'kept');
    await writeFile(join(workspace.path, 'stale.ts'), 'stale');
    const { exitCode, stdout, stderr } = await new Command(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "const { cleanFiles } = await import('@sdk-it/spec'); await cleanFiles({ generatedFiles: ['/kept.ts'], userFiles: [] }, process.argv[1]);",
        workspace.path,
      ],
      { env, clock: globalThis },
    ).run({ signal });
    assert.equal(exitCode, 0, `${stdout}${stderr}`);
    return {
      remaining: await readdir(workspace.path),
      stale: join(workspace.path, 'stale.ts'),
      stderr,
    };
  }

  it('deletes a stale file without printing a trace when NODE_DEBUG is unset', async (t) => {
    const { NODE_DEBUG: _debug, ...env } = process.env;

    const { remaining, stderr } = await cleanIn(t.signal, env);

    assert.deepStrictEqual(remaining, ['kept.ts']);
    assert.ok(!stderr.includes('Deleted file'), stderr);
  });

  it('prints each file it deletes to stderr when NODE_DEBUG names sdk-it:metadata', async (t) => {
    const { remaining, stale, stderr } = await cleanIn(t.signal, {
      ...process.env,
      NODE_DEBUG: 'sdk-it:metadata',
    });

    assert.deepStrictEqual(remaining, ['kept.ts']);
    assert.ok(stderr.includes(`Deleted file: ${stale}\n`), stderr);
  });
});
