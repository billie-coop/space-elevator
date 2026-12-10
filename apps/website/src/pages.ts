import ci from './docs/ci.md?raw';
import commands from './docs/commands.md?raw';
import files from './docs/files.md?raw';
import gettingStarted from './docs/getting-started.md?raw';
import library from './docs/library.md?raw';
import support from './docs/support.md?raw';

export interface DocPage {
  /** The hash route, as in `#getting-started`. */
  readonly id: string;
  readonly title: string;
  readonly markdown: string;
}

/** The docs pages, in sidebar order. Each is a Markdown file in `src/docs`. */
export const DOC_PAGES: ReadonlyArray<DocPage> = [
  { id: 'getting-started', title: 'Getting started', markdown: gettingStarted },
  { id: 'commands', title: 'Commands', markdown: commands },
  { id: 'files', title: 'Listing files', markdown: files },
  { id: 'ci', title: 'CI', markdown: ci },
  { id: 'support', title: 'Store support', markdown: support },
  { id: 'library', title: 'Library', markdown: library },
];

export const findPage = (id: string): DocPage | undefined => DOC_PAGES.find((p) => p.id === id);
