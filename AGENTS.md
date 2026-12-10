# space-elevator

App Store and Google Play listings kept as files, published as `@billie-coop/space-elevator`. This repo follows the [Billie Co-op open-source stack](https://github.com/billie-coop/oss).

## Layout

- `packages/space-elevator`: the published package. Source in `src/`, tests in `test/`, the CLI in `src/cli.ts`, and the agent skill in `skills/space-elevator/SKILL.md` (keep it in step when commands change).
- `examples/my-app`: example listings for both stores.
- `apps/website`: the docs site (Vite, React, Tailwind) and its TypeDoc API reference, deployed to GitHub Pages by `docs.yml`. Pages are Markdown in `apps/website/src/docs`; change them with the CLI or the listing schema, and `src/docs.test.ts` fails when a command, flag, field or device folder is missing.
- The support chart (what space-elevator does on each store) is data in `apps/website/src/support.ts`. When a feature lands, change it there and run `bun run support`, which writes it into the package README and the Store support page; `docs.test.ts` fails while either is stale.

## Commands

mise pins Node and Bun (`mise.toml`); Bun installs and runs scripts.

```bash
bun install
bun run verify      # check, typecheck, test and build: what CI runs
bun run check       # vp check: Oxlint and Oxfmt (check:fix to fix)
bun run typecheck   # tsc -b, TypeScript 7 patched by effect-tsgo for Effect diagnostics
bun run test        # vp test (Vitest, on Node)
bun run build       # vp pack: dist/index.js, dist/cli.js and types; the docs site and API reference
bun run dev         # the docs site on localhost:5419
bun run support     # write the support chart from apps/website/src/support.ts
```

Try the CLI without credentials: `node packages/space-elevator/dist/cli.js doctor examples/my-app`.

## Conventions

- Use Effect's own modules (Schema, Schedule, Duration, Clock, Config) over hand-written versions.
- Tests are offline: they swap in `HttpClientTest` and use `TestClock` for anything timed. Import from `vite-plus/test`, not `vitest`.
- `bunfig.toml` pins exact versions and only installs releases at least 14 days old. Effect (pinned at 4.1.6, like every Billie Co-op repo) is excepted, with the undici and ws versions it needs.
- No secrets, real app ids or bundle ids in fixtures; use `com.example.*` and `example.com`.
- The repo will be public: commits and PRs carry no internal names or links.
- Releases run from `.github/workflows/release.yml` by hand.
