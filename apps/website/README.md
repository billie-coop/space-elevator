# website

The docs site for space-elevator: an overview, the docs pages and the API reference. Vite, React and Tailwind, deployed to GitHub Pages by `.github/workflows/docs.yml`.

```sh
bun run dev                     # from the repo root: TypeDoc, then the dev server on :5419
bun run --filter website build  # static site in apps/website/dist
```

- The docs pages are Markdown in `src/docs`, listed in `src/pages.ts`. Sections link as `#<page>/<section>`, so links work on GitHub Pages without a server fallback.
- The API reference is TypeDoc's HTML, written to `public/api` (ignored by git) from `packages/space-elevator/src/index.ts`. TypeDoc needs TypeScript's JavaScript API, which TypeScript 7 doesn't have yet, so this package pins TypeScript 6 for TypeDoc alone.
- `src/docs.test.ts` fails when a command, a `metadata.json` field or a screenshot device folder is missing from the pages, so the docs keep up with the package.
- The theme follows the other Billie co-op sites: dark by default, with the Light/Dark choice kept in `billie-coop-theme` localStorage.
