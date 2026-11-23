# @obsidion/wallet-features

Each wallet domain's view Selectors, screen flows, Tasks and copy, written once for both fronts. The web wallet's views and the React Native app's screens draw what a Selector returns, in words from the domain's copy file. The React Native app runs these Selectors in Hermes, over stores mirrored from its hidden web view, so nothing here may need React, the DOM or a browser global, and nothing outside `src/engine/` may need a runtime value of front-core or the SDK. A Selector that still calls front-core helpers at run time is the exception until S9, tracked in ZKM-2271, and says so itself: its first line, `// hermes-check: skipped until S9 -- ZKM-2271`, makes `pnpm test:hermes` skip it, and an `eslint-disable-next-line … -- ZKM-2271` sits over each of its front-core imports. `grep -rl 'hermes-check:' src` lists them.

Domains move in from `packages/web-wallet/src/features/`. `token` holds a token's name and the shared service per token. `fees` holds the high-fee notices' copy and, in `src/engine/fees/`, the FPC refuel Task. `operations` holds the runner every user-started transaction goes through, the Selectors over its records and the flows' words, and, in `src/engine/operations/`, the Tasks that mark, settle and sweep them. `identity` holds the gate before a passkey ceremony, the adoption of a passkey's account, sign-out and logout, and the moved-account check with the Task that catches a session up with a move. Its flows sit in `src/engine/identity/`, where they read the front through the page's `WalletPlatform`, and its copy in `src/identity/`. `migration` holds the upgrade's state as the action gate reads it. `registration` holds the quote and admission rules, the subscription checks and the registration views' copy in `src/registration/`, and its Tasks and the read of a registration's stage in `src/engine/registration/`. The rules take the build's asks from their caller as `AskRules`. The Tasks take them, and the chain reads the web still owns, as arguments from the front's Task builder; identity's moved-account catch-up takes its chain reads and session writes the same way. `contacts` holds its views' copy in `src/contacts/`, and in `src/engine/contacts/` the account's XMTP inbox, the receiver ports it runs over the account's stores, and the steps that compose, announce and decline a payment request between contacts. The inbox runs over a client its front builds and owns: the web builds it in the tab that holds the XMTP Web Lock, and keeps that lifecycle and the live sender. `requests` holds the copy of its requests screen and unavailable notice in `src/requests/`, and in `src/engine/requests/` the step that stores a request before its link is shared and the checks a request link must pass before the wallet pays it. `receive` holds its live code's rules and its contact picker's copy in `src/receive/`. `paylink` holds its link types, the claim window's arithmetic and words, the golden ticket's threshold, unit and offer Selectors, the signup quote, and the copy of its claim sheet, new-link screen and sender line in `src/paylink/`, and in `src/engine/paylink/` a link's identity, the route for pasted link text and a link's one burn to Ethereum. `notifications` holds the bell's reads over the session's stores in `src/notifications/`. `sipa` holds the deposit target's types and what a deposit of a picked token credits in `src/sipa/`, and in `src/engine/sipa/` the self-sweep flow, which signs over the L1 exit the page's `WalletPlatform` gives it. Its reads, the sweep's parts and the sweep routes sit in front-core's `engine/deposits/`. `allowance` holds the Selectors over the account's sponsored-transaction allowance in `src/allowance/`: its Settings row, the block on a sponsored action the allowance can no longer pay for, and the words for a sponsored batch the fee payer refused.

`src/actionGate.ts` decides whether an action may start now, and why not, over the account's state that each front reads. `src/engine/shortLinks.ts` builds the URL a link is shared by, from the SDK's link codec and the origins on the front's `WalletPlatform`. `src/eip681.ts` builds the EIP-681 transfer URIs that the deposit and accountless pay QR codes encode.

`src/engine/` holds the flows and Tasks. They import `@obsidion/front-core/headless` and `@obsidion/sdk` directly, and run where the engine runs: the web wallet, and the React Native app's hidden web view. `src/engine/sessionTasks.ts` builds a Session's Tasks and parts over its core. Each front passes it its own part: the domains it still wires itself, which join the shared Tasks here as each one moves. `src/engine/paylink/` holds the sent links' sweep. What differs per front reaches the engine through front-core's `WalletPlatform`, which each front implements once.

`pnpm test:hermes` skips `src/engine/` until S9. S9's native PXE removes the hidden web view, and the check then bundles the whole package again. The skip is `SKIPPED_UNTIL_S9` in `scripts/hermes-check.mjs`.

## Where it sits

Above `@obsidion/front-core` and `@obsidion/sdk`, below `web-wallet`. It reaches front-core only through `@obsidion/front-core/headless`, never the root, `./react` or `./assets`. Only `src/engine/` imports runtime values of front-core and the SDK. Every other file imports them, and `src/engine/`, for types only: Metro cannot resolve front-core's `.js` import specifiers, so a runtime import there fails `pnpm test:hermes`. A runtime value a Selector needs, such as `TxInFlightError`, lives in `@obsidion/core`. Its dependencies are declared in `package.json`, so `pnpm graph:check` fails if one of them ever imports it back.

## Layout

`src/<domain>/` holds one domain's Selectors, copy and pure helpers, and `src/engine/<domain>/` its flows and Tasks. A domain is named after the web wallet's `features/<domain>/` and ranked in the same order ([the refactor preamble](../../docs/proposals/web-wallet-refactor-preamble.md), "The order:"). A domain imports only domains ranked below it, and nothing here imports web-wallet. `src/engine/sessionTasks.ts`, the builder, sits above every domain and may import any of them. `scripts/debt-check.mjs` checks both over one feature graph that spans this package and web-wallet's `features/`, and reads `src/engine/<domain>/` as part of its domain.

A domain's words live beside it in a `<name>.copy.ts` file, which imports nothing. Selectors return codes, and a view turns a code into words from the copy file.

There are no barrels. Each file is its own entry: `@obsidion/wallet-features/<domain>/<file>` resolves to `src/<domain>/<file>.ts`, and `@obsidion/wallet-features/engine/<domain>/<file>` to `src/engine/<domain>/<file>.ts`, under the `source` condition (typecheck, tests, the dev server and the Hermes check), and to `dist/<domain>/<file>.js` for a production build.

## Checks

| Command | What it checks |
| --- | --- |
| `pnpm typecheck` | tsc with front-core's compiler options, since it reads front-core's source, and no Node types. The DOM types compile, so the browser-global rule below is what keeps them out. Then ESLint: the wallet rules (`@obsidion/lint-config`, with all of `src/` on the engine list) and this package's own rules in `eslint.config.mjs`. |
| `pnpm test` | The node tests. `test/eslintConfig.test.ts` lints fixture snippets to prove each of this package's rules fires. |
| `pnpm test:hermes` | Metro bundles every source file outside `src/engine/` (until S9) for iOS and Android with React Native's Babel transformer, and the Hermes compiler from `hermes-compiler` compiles each bundle. It needs Linux x64 or macOS. CI3 runs it (`scripts/test-cmds.sh`). |

This package's lint rules:

- No React, React DOM, React Native or `@obsidion/web-ds` import, and no JSX.
- No import of front-core but `./headless`, and no import of this package by its own name.
- Outside `src/engine/`, front-core's `./headless`, the SDK and `src/engine/` are imported for types only.
- Outside `src/engine/`, viem is imported for types only.
- An `import()` call or an `import()` type meets the same import rules.
- No browser global (`window`, `document`, `navigator`, `localStorage` and the rest), bare or through `globalThis`.
- A `.copy.ts` file imports nothing.
- No barrel: no file named `index`, no re-export, and no import of a folder or an `index` file.
