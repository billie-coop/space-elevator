# CI

space-elevator runs the same in CI as on your machine. Pass `--yes` so a write doesn't wait for someone to type `push`; without it, a command with no terminal writes nothing.

## Check the plan on every pull request

A dry run in a pull request shows what merging would change on the stores, and fails if a file doesn't load (an over-long subtitle, say).

```yaml
# .github/workflows/store-plan.yml
name: Store plan

on:
  pull_request:
    paths: ['stores/**']

jobs:
  plan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: actions/setup-node@v6
        with:
          node-version: 24
      - run: npm ci
      - run: npx space-elevator push --dry-run
        env:
          APP_STORE_CONNECT_ISSUER_ID: ${{ secrets.APP_STORE_CONNECT_ISSUER_ID }}
          APP_STORE_CONNECT_KEY_ID: ${{ secrets.APP_STORE_CONNECT_KEY_ID }}
          APP_STORE_CONNECT_PRIVATE_KEY: ${{ secrets.APP_STORE_CONNECT_PRIVATE_KEY }}
          GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL: ${{ secrets.GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL }}
          GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: ${{ secrets.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY }}
```

Pull requests from forks don't get your repository's secrets, so the step can't reach the stores there.

## Ship from a workflow you run by hand

Once the build is uploaded to both stores, `ship` stages the rest. A workflow you start by hand keeps a person deciding when a release goes out:

```yaml
# .github/workflows/store-ship.yml
name: Ship store release

on:
  workflow_dispatch:
    inputs:
      version:
        description: 'Version to release (blank: read it from app.json)'
        required: false

jobs:
  ship:
    runs-on: ubuntu-latest
    timeout-minutes: 60
    steps:
      - uses: actions/checkout@v6
      - uses: actions/setup-node@v6
        with:
          node-version: 24
      - run: npm ci
      - run: npx space-elevator ship --yes
        env:
          RELEASE_VERSION: ${{ inputs.version }}
          APP_STORE_CONNECT_ISSUER_ID: ${{ secrets.APP_STORE_CONNECT_ISSUER_ID }}
          APP_STORE_CONNECT_KEY_ID: ${{ secrets.APP_STORE_CONNECT_KEY_ID }}
          APP_STORE_CONNECT_PRIVATE_KEY: ${{ secrets.APP_STORE_CONNECT_PRIVATE_KEY }}
          GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL: ${{ secrets.GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL }}
          GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: ${{ secrets.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY }}
```

`ship` waits up to 45 minutes for App Store Connect to process the build (`--wait-minutes` changes it), so give the job time. If the wait runs out, run the workflow again: each step re-reads the live state.

Submitting for review and going live are separate steps: add `npx space-elevator submit-review --yes` as a later job, or run it yourself once you've checked the release.

## Tips

- An empty `RELEASE_VERSION` counts as unset, so the version comes from your files.
- `--platform ios` or `--platform android` ships one store; a job with only one store's secrets skips the other store anyway.
- In a monorepo, pass the app's folder: `npx space-elevator ship apps/my-app --yes`.
- Store the `.p8` key's contents as the secret, newlines and all; `\n` written out works too.
