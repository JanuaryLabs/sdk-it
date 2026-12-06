import { atomicWrite } from '@zukhruf/fs';
import { join, resolve } from 'node:path';

import { generate } from '@sdk-it/typescript';

import { hashProject, isCurrentGeneratedPackage } from './cache.ts';
import { compileGeneratedPackage } from './compiler.ts';
import type { ProjectConfig } from './config.ts';

type ProjectOpenApi = Parameters<typeof generate>[0];

export async function writeProjectClient(
  openapi: ProjectOpenApi,
  config: ProjectConfig,
): Promise<void> {
  const output = resolve(config.output ?? '.sdk-it');
  const { packageName } = config;
  const hash = hashProject(openapi, config.name, packageName);
  if (await isCurrentGeneratedPackage(output, hash)) return;

  await generate(openapi, {
    output,
    mode: 'full',
    name: config.name,
    packageName,
    readme: false,
  });
  await compileGeneratedPackage(output, packageName);
  await atomicWrite(join(output, '.project-hash'), hash, { clock: globalThis });
}
