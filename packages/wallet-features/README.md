# @obsidion/wallet-features

Each wallet domain's view Selectors, screen flows, Tasks and copy, written once for both fronts. The web wallet's views and the React Native app's screens draw what a Selector returns, in words from the domain's copy file. The React Native app runs these Selectors in Hermes, over stores mirrored from its hidden web view, so nothing here may need React, the DOM or a browser global, and nothing outside `src/flows/` may need a runtime value of front-core or the SDK. A Selector that still calls front-core helpers at run time is the exception until S9, tracked in ZKM-2271, and says so itself: its first line, `// hermes-check: skipped until S9 -- ZKM-2271`, makes `pnpm test:hermes` skip it, and an `eslint-disable-next-line … -- ZKM-2271` sits over each of its front-core imports. `grep -rl 'hermes-check:' src` lists them.

Domains move in from `packages/web-wallet/src/features/`. `token` holds a token's name and the shared service per token. `fees` holds the high-fee notices' copy and, in `src/flows/fees/`, the FPC refuel Task. `operations` holds the runner every user-started transaction goes through, the Selectors over its records and the flows' words, and, in `src/flows/operations/`, the Tasks that mark, settle and sweep them. `identity` holds the gate before a passkey ceremony, the adoption of a passkey's account, sign-out and logout, and the moved-account check with the Task that catches a session up with a move. Its flows sit in `src/flows/identity/`, where they read the front through the page's `WalletPlatform`, and its copy in `src/identity/`. `migration` holds the upgrade's state as the action gate reads it, its errors, its mount's copy and the upgrade's copy in `src/migration/`, and in `src/flows/migration/` the upgrade's queue, the sends it gates on the prover, the Task that reads the account's metadata record, the upgrade lock and the old versions' marks, the freeze and feature watches, the probe of what an old version still holds, the history import, the readers of a retired source's links, SIPAs, Savings deposits and history, the migration session, an old version's exit and the sources Withdraw offers, the upgrade run's account and price, the old versions' leftovers no balance shows and the words each leftover shows, the probe that binds a session to the retired sources' readers, the rollup migration's page-wide stores, and the gate each passkey prompt of an upgrade waits on. They read the device's wallet store and the account's storage through the page's `WalletPlatform`, and take their front-core reads as defaults their tests replace. The migration session also takes the device's locks, a source generation's signer and the prover from the platform, and the probe opens a retired rollup through the platform's source-chain opener. The web keeps the hooks over the lock, the... (line truncated to 2000 chars)

`donate` holds a donation link's amounts in `src/donate/`, and in `src/flows/donate/` the donate page's Transition with the donation's limit, its flow (a visitor's log-in choice, or an account's Withdraw start, locked to DAI at the link's Ethereum address). A donation link names its donation in its query, read by the SDK's `donationFromQuery`.

`src/actionGate.ts` decides whether an action may start now, and why not, over the account's state that each front reads. `src/flows/shortLinks.ts` builds the URL a link is shared by, from the SDK's link codec and the origins on the front's `WalletPlatform`. `src/flows/requestOpened.ts` reports a payer opening a request through the page's telemetry, once per request per page load, for the contact pay screen and the request link's page alike. `src/eip681.ts` builds the EIP-681 transfer URIs that the deposit and accountless pay QR codes encode. `src/groupedCents.ts` groups a decimal figure to the cent, so an amount and the limit it is checked against read alike. `src/money.ts` shows a token balance as dollars and cents. `src/format.ts` holds the money figures every front shares: whole cents, dollar figures and coin figures. `src/fmt.ts` fills a copy string's `{name}` placeholders. `src/connectStash.ts` keeps an inbound `/connect` link in the tab's stash until contacts' `/connect` flow takes it, so any screen that must keep a pending connect can ask for it.

`src/flows/` holds the flows and the Tasks that drive them. It is not a second engine: the shared Stores, Services, Queries and Tasks stay in front-core's `engine/<domain>/`. The files here import `@obsidion/front-core/headless` and `@obsidion/sdk` directly, and run where the engine runs: the web wallet, and the React Native app's hidden web view. `src/flows/sessionTasks.ts` builds a Session's Tasks and parts over its core. Each front passes it its own part: the domains it still wires itself, which join the shared Tasks here as each one moves. `src/flows/paylink/` holds the sent links' sweep. What differs per front reaches the engine through front-core's `WalletPlatform`, which each front implements once.

`pnpm test:hermes` skips `src/flows/` until S9. S9's native PXE removes the hidden web view, and the check then bundles the whole package again. The skip is `SKIPPED_UNTIL_S9` in `scripts/hermes-check.mjs`.

## Where it sits

Above `@obsidion/front-core` and `@obsidion/sdk`, below `web-wallet`. It reaches front-core only through `@obsidion/front-core/headless`, never the root, `./react` or `./assets`. Only `src/flows/` imports runtime values of front-core and the SDK. Every other file imports them, and `src/flows/`, for types only: Metro cannot resolve front-core's `.js` import specifiers, so a runtime import there fails `pnpm test:hermes`. A runtime value a Selector needs, such as `TxInFlightError`, lives in `@obsidion/core`. Its dependencies are declared in `package.json`, so `pnpm graph:check` fails if one of them ever imports it back.

## Layout

`src/<domain>/` holds one domain's Selectors, copy and pure helpers, and `src/flows/<domain>/` its flows and Tasks. A domain is named after the web wallet's `features/<domain>/` and ranked in the same order ([the refactor preamble](../../docs/proposals/web-wallet-refactor-preamble.md), "The order:"). A domain imports only domains ranked below it, and nothing here imports web-wallet. `src/flows/sessionTasks.ts`, the builder, sits above every domain and may import any of them. `scripts/debt-check.mjs` checks both over one feature graph that spans this package and web-wallet's `features/`, and reads `src/flows/<domain>/` as part of its domain.

A domain's words live beside it in a `<name>.copy.ts` file, which imports nothing. Selectors return codes, and a view turns a code into words from the copy file.

There are no barrels. Each file is its own entry: `@obsidion/wallet-features/<domain>/<file>` resolves to `src/<domain>/<file>.ts`, and `@obsidion/wallet-features/flows/<domain>/<file>` to `src/flows/<domain>/<file>.ts`, under the `source` condition (typecheck, tests, the dev server and the Hermes check), and to `dist/<domain>/<file>.js` for a production build.

## Checks

| Command | What it checks |
| --- | --- |
| `pnpm typecheck` | tsc with front-core's compiler options, since it reads front-core's source, and no Node types. The DOM types compile, so the browser-global rule below is what keeps them out. Then ESLint: the wallet rules (`@obsidion/lint-config`, with all of `src/` on the engine list) and this package's own rules in `eslint.config.mjs`. |
| `pnpm test` | The node tests. `test/eslintConfig.test.ts` lints fixture snippets to prove each of this package's rules fires. |
| `pnpm test:hermes` | Metro bundles every source file outside `src/flows/` (until S9) for iOS and Android with React Native's Babel transformer, and the Hermes compiler from `hermes-compiler` compiles each bundle. It needs Linux x64 or macOS. CI3 runs it (`scripts/test-cmds.sh`). |

This package's lint rules:

- No React, React DOM, React Native or `@obsidion/web-ds` import, and no JSX.
- No import of front-core but `./headless`, and no import of this package by its own name.
- Outside `src/flows/`, front-core's `./headless`, the SDK and `src/flows/` are imported for types only.
- Outside `src/flows/`, viem is imported for types only.
- An `import()` call or an `import()` type meets the same import rules.
- No browser global (`window`, `document`, `navigator`, `localStorage` and the rest), bare or through `globalThis`.
- A `.copy.ts` file imports nothing.
- No barrel: no file named `index`, no re-export, and no import of a folder or an `index` file.
