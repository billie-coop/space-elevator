# space-elevator

App Store and Google Play listings kept as files, with a diff before every write and one `ship` command. A command line and TypeScript library, built on [Effect](https://effect.website).

We use it ourselves, and it works for us. If it's useful to you, use it, or base your own tooling on it.

Usage, credentials and the file layout are in [`packages/space-elevator/README.md`](./packages/space-elevator/README.md), which is also the README on npm.

## Layout

- `packages/space-elevator`: the published `@billie-coop/space-elevator` package.
- `examples/my-app`: an app folder with example listings for both stores.

## Development

[mise](https://mise.jdx.dev) installs the Node and Bun versions pinned in `mise.toml`.

```sh
mise install
bun install
bun run verify   # lint, format, typecheck, test and build: what CI runs
```

The tests are offline: no store credentials needed.

## License

[MIT](./LICENSE)
