# space-elevator

App Store and Google Play listings kept as files, published as `@billie-coop/space-elevator`. This repo follows the [Billie Co-op open-source stack](https://github.com/billie-coop/oss).

## Layout

- `packages/space-elevator`: the published package. Source in `src/`, tests in `test/`, the CLI in `src/cli.ts`, and the agent skill in `skills/space-elevator/SKILL.md` (keep it in step when commands change).
- `examples/my-app`: example listings for both stores.
- `apps/website`: the docs site (Vite, React, Tailwind) and its TypeDoc API reference, deployed to GitHub Pages by `docs.yml`. Pages are Markdown in `apps/website/src/docs`; change them with the CLI or the listing schema, and `src/docs.test.ts` fails when a command, flag, field or device folder is missing.
- The support chart (what space-elevator does on each store) is data in `apps/website/src/support.ts`. When a feature lands, change it there and run `bun run support`, which writes it into the package README and the Store support page; `docs.test.ts` fails while either is stale.
- `.charlotte/`: the release config, change files and deploy records for [charlotte](https://github.com/billie-coop/charlotte), which releases the package.

## Commands

mise pins Node and Bun (`mise.toml`); Bun installs and runs scripts. Run Bun through mise (mise activated in your shell, or `mise x -- bun …`): a global Bun can be the wrong version.

```bash
bun install
bun run verify      # check, sync:check, typecheck, test and build: what CI runs
bun run check       # vp check: Oxlint and Oxfmt (check:fix to fix)
bun run sync        # serenity-now: workspace dependencies and tsconfig references follow the imports (sync:check to check)
bun run typecheck   # tsc -b, TypeScript 7 patched by effect-tsgo for Effect diagnostics
bun run test        # vp test (Vitest, on Node)
bun run build       # vp pack: dist/index.js, dist/cli.js and types; the docs site and API reference
bun run dev         # the docs site on localhost:5419
bun run support     # write the support chart from apps/website/src/support.ts
bun run charlotte status   # the version, the next release and the pending change files
```

Try the CLI without credentials: `node packages/space-elevator/dist/cli.js doctor examples/my-app`.

## Conventions

- Use Effect's own modules (Schema, Schedule, Duration, Clock, Config) over hand-written versions.
- serenity-now (`serenity-now.config.jsonc`) owns each workspace's workspace dependencies, its tsconfig `paths` and `references`, and the root `tsconfig.json`'s project list. After changing imports between workspaces, or adding one, run `bun run sync` and commit what it changes rather than editing those by hand. Import another workspace by package name: a relative import into it (`../../../packages/space-elevator/src/…`) stops sync. The website loads the package from source through the `@billie-coop/source` condition in its `vite.config.ts`; plain file reads (`new URL(…, import.meta.url)`, typedoc's config) are fine.
- Tests are offline: they swap in `HttpClientTest` and use `TestClock` for anything timed. Import from `vite-plus/test`, not `vitest`.
- `bunfig.toml` pins exact versions and only installs releases at least 14 days old. Effect (pinned at 4.1.6, like every Billie Co-op repo) is excepted, with the undici and ws versions it needs, and so is charlotte.
- No secrets, real app ids or bundle ids in fixtures; use `com.example.*` and `example.com`.
- The repo will be public: commits and PRs carry no internal names or links.

## Releasing

[charlotte](https://github.com/billie-coop/charlotte) (`@billie-coop/charlotte`, a devDependency) releases the package, the way charlotte releases itself.

- A pull request that changes `packages/space-elevator` adds a change file: `bun run charlotte add space-elevator:patch --note "…"` (`minor`, `major`, or `none` for a change users won't notice). The note is what users read in `CHANGELOG.md` and the GitHub release. CI's Change files check fails without one.
- No version-bump pull request: run the Release workflow (`release.yml`) by hand from `main`, once as a dry run (the default), then with dry run unticked. It runs charlotte's release action (pinned to charlotte's tag in `release.yml`): `verify`, then `charlotte version` (package version, `CHANGELOG.md`, change files used up), `charlotte commit` and `charlotte push` (the release commit and its `v<version>` tag on main), `charlotte release` (the GitHub release, through `charlotte-github release`), and deploys the release to its two targets.
- Targets, in `.charlotte/config.json`, are charlotte's building blocks: `npm` (`charlotte-npm publish`: builds and packs the package, installs the tarball in an empty project, imports and requires it, runs `space-elevator --version` and `--help`, publishes with npm trusted publishing and provenance; pre-releases to `next`) and `docs` (`charlotte-github run-workflow`: runs `docs.yml` at the tag and waits). A dry run takes each as far as it can without deploying. The docs deploy with each release, so they match what's on npm; a docs-only change goes live with the next release. charlotte records each deploy in `.charlotte/deploys/space-elevator.json` on main; deploy only through `charlotte deploy`, or the record goes stale.
