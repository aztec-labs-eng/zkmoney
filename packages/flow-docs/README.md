# Flow docs

An internal site that shows how each main zk.money flow works, end to end. Each page has the happy path as an animated diagram beside the wallet's screens, a map of the edge cases, and links to the tests that cover them. It follows the [card docs site](https://github.com/aztec-labs-eng/zkmoney-card/pull/163) and draws with [Scrawl](https://github.com/dbanks12/scrawlies).

The package is a standalone pnpm project outside the workspace, with its own lockfile.

```shell
cd packages/flow-docs
corepack pnpm install
corepack pnpm dev      # dev server on :5178; restart it after a flow changes
corepack pnpm build    # static site in dist
corepack pnpm check    # only checks that every reference resolves; needs no install
```

## Edit a flow

`flows/<key>.mjs` is the only source of a flow. `scripts/generate.mjs` writes its page and diagrams, which git ignores. [`flows/paylink.mjs`](flows/paylink.mjs) shows every field.

- `steps` is the happy path. Each step is one message of the sequence diagram.
- `actors` are the lanes. Blue is the wallet, gray a person or an outside party, teal an off-chain service, orange Ethereum and purple Aztec.
- `cases` are the edge cases. `at` is the number of the step a case leaves from.
- `tests` names each test by its file and its title, copied from the source. The generator finds the line and works out the kind of test. Set `outdated: true` on a test that cannot pass as written, so it does not count as cover.
- `headless` says what a test without the UI still needs. `interface` is `ready`, `close` or `no`. `calls` are the functions a script starts from, `inUi` is what only the UI does, `closest` is the nearest test. `verdict` is `add`, `repair` or `skip`, and `why` gives the reason. `next` is the work, for `add` and `repair` alone.
- A case names its `tests`, or says in `noTest` why it needs none. A test's `row` names one case of an `it.each` table in place of `title`.
- `code` and `docs` are repository paths. `path#symbol` links to the symbol's declaration.

CI and the build fail when a title, path, symbol or screen no longer exists. The Test coverage page lists every UI E2E test, so a new spec that no flow links shows up there. The Headless tests page collects every flow's verdict.

## Update the wallet screens

The JPEGs in `screens/` come from the web wallet's demo mode, on fixture data. Each flow's `screens` names the routes. Capture them again after the UI changes:

```shell
corepack pnpm screens deposit    # one flow; no name captures all of them
```

This needs a bootstrapped checkout and the web wallet's Playwright Chromium. See the [UI capture guide](../web-wallet/scripts/ui-capture/README.md).

## Hosting

[flows.dev.zk.money](https://flows.dev.zk.money) serves the site behind a password. The `Deploy Flow Docs` workflow publishes it after each merge to `main` that changes this package or the UI E2E tests. [Websites](../../iac/websites/README.md#flow-docs) describes the hosting and how to set the password.
