import { useEffect, useMemo, useRef, useState } from 'react';
import { renderPage } from '../markdown';
import { DOC_PAGES, findPage } from '../pages';

/** Scroll a section heading under the sticky header, or to the top. */
const scrollTo = (section: string | undefined): void => {
  const target = section ? document.getElementById(section) : null;
  if (target) target.scrollIntoView({ block: 'start' });
  else window.scrollTo({ top: 0 });
};

function Sidebar({ pageId, activeId }: { pageId: string; activeId: string }) {
  const toc = useMemo(() => {
    const page = findPage(pageId);
    return page ? renderPage(page.id, page.markdown).toc.filter((t) => t.level === 2) : [];
  }, [pageId]);
  return (
    <ul className="doc-sidebar">
      {DOC_PAGES.map((page) => (
        <li key={page.id}>
          <a href={`#${page.id}`} aria-current={page.id === pageId ? 'page' : undefined}>
            {page.title}
          </a>
          {page.id === pageId && toc.length > 0 && (
            <ul>
              {toc.map((entry) => (
                <li key={entry.id}>
                  <a
                    href={`#${entry.id}`}
                    className={activeId === entry.id ? 'is-active' : undefined}
                  >
                    {entry.text}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
      <li>
        <a href="api/index.html">API reference ↗</a>
      </li>
    </ul>
  );
}

/**
 * One docs page: a Markdown file from `src/docs`, with the page list and its
 * sections in a sidebar. Sections link as `#<page>/<section>`.
 */
export function DocView({ pageId, section }: { pageId: string; section: string | undefined }) {
  const articleRef = useRef<HTMLElement>(null);
  const [activeId, setActiveId] = useState('');
  const page = findPage(pageId);
  const rendered = useMemo(() => (page ? renderPage(page.id, page.markdown) : undefined), [page]);

  useEffect(() => {
    scrollTo(section);
  }, [pageId, section]);

  // Highlight the section in view
  useEffect(() => {
    const root = articleRef.current;
    if (!root) return;
    setActiveId('');
    const observer = new IntersectionObserver(
      (observed) => {
        for (const entry of observed) {
          if (entry.isIntersecting) {
            setActiveId(entry.target.id);
            return;
          }
        }
      },
      // A band just below the sticky header: the heading crossing it is active
      { rootMargin: '-96px 0px -75% 0px' },
    );
    for (const h of root.querySelectorAll('h2')) observer.observe(h);
    return () => observer.disconnect();
  }, [pageId]);

  if (!page || !rendered) return null;
  const index = DOC_PAGES.indexOf(page);
  const next = DOC_PAGES[index + 1];

  return (
    <div className="doc-layout">
      <details className="doc-mobile-nav">
        <summary>Docs pages</summary>
        <nav aria-label="Docs pages">
          <Sidebar pageId={pageId} activeId={activeId} />
        </nav>
      </details>
      <nav className="doc-nav" aria-label="Docs pages">
        <div className="doc-nav-inner">
          <Sidebar pageId={pageId} activeId={activeId} />
        </div>
      </nav>
      <div className="doc-body">
        <header className="docs-intro">
          <h1>{rendered.title}</h1>
        </header>
        <article
          ref={articleRef}
          className="doc-prose prose max-w-none"
          dangerouslySetInnerHTML={{ __html: rendered.html }}
        />
        {next ? (
          <a className="doc-next" href={`#${next.id}`}>
            <span>Next</span>
            {next.title} →
          </a>
        ) : (
          <a className="doc-next" href="api/index.html">
            <span>Next</span>
            API reference →
          </a>
        )}
      </div>
    </div>
  );
}
