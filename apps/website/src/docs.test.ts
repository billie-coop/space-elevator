import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vite-plus/test';
import {
  AppleListing,
  AppleStoreConfig,
  DEVICE_FAMILIES,
  PlayListing,
  PlayStoreConfig,
} from '../../../packages/space-elevator/src/schema/store-config';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

const commandsPage = read('./docs/commands.md');
const filesPage = read('./docs/files.md');
const cliSource = ['cli.ts', 'cli/reviews.ts', 'cli/go-live.ts']
  .map((file) => read(`../../../packages/space-elevator/src/${file}`))
  .join('\n');

/** The docs pages name every part of the package a user touches. */
describe('docs pages', () => {
  it('cover every command', () => {
    const commands = [
      ...cliSource.matchAll(/(?:appDirCommand|writeCommand|Command\.make)\(\s*'([a-z-]+)'/g),
    ]
      .map((m) => m[1])
      .filter((name) => name !== 'space-elevator');
    expect(commands.length).toBeGreaterThan(5);
    for (const name of commands) expect(commandsPage).toContain(`## ${name}\n`);
  });

  it('cover every flag', () => {
    const flags = [
      ...cliSource.matchAll(/Flag\.(?:Boolean|Finite|Literals|String)\('([a-z-]+)'/g),
    ].map((m) => m[1]);
    expect(flags.length).toBeGreaterThan(3);
    for (const flag of flags) expect(commandsPage).toMatch(new RegExp(`--(no-)?${flag}\\b`));
  });

  it('cover every metadata.json field', () => {
    for (const schema of [AppleStoreConfig, AppleListing, PlayStoreConfig, PlayListing]) {
      for (const field of Object.keys(schema.fields)) expect(filesPage).toContain(`\`${field}\``);
    }
  });

  it('cover every screenshot device folder', () => {
    for (const family of Object.keys(DEVICE_FAMILIES)) {
      expect(filesPage).toMatch(new RegExp(`\\| \`${family.replace('.', '\\.')}\` +\\|`));
    }
  });
});
