import { Marked } from 'marked';

export interface TocEntry {
  readonly id: string;
  readonly text: string;
  readonly level: 2 | 3;
}

export interface RenderedPage {
  /** The page's h1, rendered by the page header rather than the article. */
  readonly title: string;
  readonly html: string;
  readonly toc: ReadonlyArray<TocEntry>;
}

/** Same slugs GitHub generates, so section links read the same in both places. */
export const slugify = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Undo marked's escaping, for heading text used in the TOC and slugs. */
const unescapeHtml = (html: string): string =>
  html
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/** Color the plan lines in command output samples: `~` changes and `→` new values. */
const renderOutput = (text: string): string => {
  const lines = text.split('\n').map((line) => {
    const escaped = escapeHtml(line);
    if (/^\s+~ /.test(line)) return `<span class="out-change">${escaped}</span>`;
    if (/^\s+→ /.test(line)) return `<span class="out-add">${escaped}</span>`;
    return escaped;
  });
  return `<pre class="output"><code>${lines.join('\n')}</code></pre>\n`;
};

/**
 * Render one docs page with heading ids baked into the HTML, collecting the
 * table of contents in the same pass. Section ids are prefixed with the page id
 * (`#commands/push`), so every section has a link of its own.
 */
export const renderPage = (pageId: string, markdown: string): RenderedPage => {
  const toc: TocEntry[] = [];
  let title = '';
  const marked = new Marked({
    renderer: {
      heading({ tokens, depth }) {
        const inline = this.parser.parseInline(tokens);
        const plain = unescapeHtml(inline.replace(/<[^>]+>/g, ''));
        if (depth === 1) {
          title = plain;
          return '';
        }
        const id = `${pageId}/${slugify(plain)}`;
        if (depth === 2 || depth === 3) toc.push({ id, text: plain, level: depth });
        return `<h${depth} id="${id}">${inline}</h${depth}>\n`;
      },
      link({ href, tokens }) {
        const text = this.parser.parseInline(tokens);
        if (/^https?:/.test(href)) {
          return `<a href="${href}" target="_blank" rel="noreferrer">${text}</a>`;
        }
        return `<a href="${href}">${text}</a>`;
      },
      code({ text, lang }) {
        return lang === 'text' ? renderOutput(text) : false;
      },
    },
  });
  const html = marked.parse(markdown, { async: false });
  return { title, html, toc };
};
