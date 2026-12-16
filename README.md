# space-elevator

App Store and Google Play listings kept as files, with a diff before every write and one `ship` command. A command line and TypeScript library, built on [Effect](https://effect.website).

We use it ourselves, and it works for us. If it's useful to you, use it, or base your own tooling on it.

Docs: [billie-coop.github.io/space-elevator](https://billie-coop.github.io/space-elevator/). The short version is in [`packages/space-elevator/README.md`](./packages/space-elevator/README.md), which is also the README on npm.

## Layout

- `packages/space-elevator`: the published `@billie-coop/space-elevator` package. `skills/space-elevator` in it is the agent skill that ships with it.
- `examples/my-app`: an app folder with example listings for both stores.
- `apps/website`: the docs site and its TypeDoc API reference, deployed to GitHub Pages.
- `.charlotte/`: releases run through [charlotte](https://github.com/billie-coop/charlotte). Pull requests carry change files, and the Release workflow runs charlotte to cut the version, publish to npm and deploy the docs.

## Development

[mise](https://mise.jdx.dev) installs the Node and Bun versions pinned in `mise.toml`.

```sh
mise install
bun install
bun run verify   # lint, format, typecheck, test and build: what CI runs
bun run sync     # workspace dependencies and tsconfig references follow the imports
bun run dev      # the docs site on localhost:5419
```

The tests are offline: no store credentials needed.

## License

[MIT](./LICENSE)
