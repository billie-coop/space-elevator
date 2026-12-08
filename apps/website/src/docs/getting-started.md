# Getting started

From nothing to a first dry run: install, store credentials, a starter file, `pull`, then `push --dry-run`. Nothing is written to a store until you leave off `--dry-run` and confirm.

## Install

```sh
npm install --save-dev @billie-coop/space-elevator
```

Node 22 or later. The package installs a `space-elevator` command; run it with `npx space-elevator` (or `bunx`, `pnpm exec`).

## Credentials

space-elevator reads credentials from environment variables. Set one store's, or both; a command with only one store's credentials skips the other store.

| Variable                              | What                                                             |
| ------------------------------------- | ---------------------------------------------------------------- |
| `APP_STORE_CONNECT_ISSUER_ID`         | App Store Connect API issuer ID                                  |
| `APP_STORE_CONNECT_KEY_ID`            | API key ID                                                       |
| `APP_STORE_CONNECT_PRIVATE_KEY`       | Contents of the `.p8` key file (newlines may be written as `\n`) |
| `GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL` | Google Play service account email                                |
| `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`  | The service account's private key (PEM)                          |

### App Store Connect

1. In App Store Connect, open Users and Access, then Integrations, then App Store Connect API.
2. Generate a team key with the App Manager role. Note its key ID and the issuer ID above the list.
3. Download the `.p8` file. Apple lets you download it once, so keep it somewhere safe.

```sh
export APP_STORE_CONNECT_ISSUER_ID=00000000-0000-0000-0000-000000000000
export APP_STORE_CONNECT_KEY_ID=ABC123DEFG
export APP_STORE_CONNECT_PRIVATE_KEY="$(cat AuthKey_ABC123DEFG.p8)"
```

### Google Play

1. In Google Cloud, enable the Google Play Android Developer API and create a service account with a JSON key.
2. In Play Console, open Users and permissions, invite the service account's email, and give it access to your app: store listing edits and releases to testing tracks.
3. Take `client_email` and `private_key` from the JSON key.

```sh
export GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL=store-bot@example-project.iam.gserviceaccount.com
export GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY="$(jq -r .private_key service-account.json)"
```

Check them with `fetch`, which writes nothing:

```sh
npx space-elevator fetch
```

## A starter file

Each app keeps its listings under `stores/`, in the app's folder. Write the bundle ID and package name, and leave the rest to `pull`:

```json
// stores/ios/metadata.json
{ "bundleId": "com.example.app", "locales": {} }
```

```json
// stores/android/metadata.json
{ "packageName": "com.example.app", "locales": {} }
```

An app with only `stores/ios` (or only `stores/android`) skips the other store.

## Pull the live listings

```sh
npx space-elevator pull
git diff stores/
```

`pull` overwrites both `metadata.json` files with what the stores hold now: every locale's text, categories, review contact details, age rating, price and availability. Commit the result; from here on the files are the source.

## A first dry run

Change something, say the iOS subtitle, and ask for the plan:

```sh
npx space-elevator push --dry-run
```

```text
========== STORE PUSH — ./stores ==========

🍎 App Store version 1.0.0 (editable)
   ~ ios.en-US.subtitle
       "Lists that keep up"
     → "Lists that keep pace"

🤖 Play
   — already up to date —

1 change(s). --dry-run — nothing written.
```

Without `--dry-run`, `push` shows the same plan and asks you to type `push` before it writes. `--yes` skips the question, for CI.

Next: the [commands](#commands), the [file format](#files) and [CI](#ci).
