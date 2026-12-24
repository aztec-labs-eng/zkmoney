# Sandbox troubleshooting

Many sandbox failures show as silence: the wallet accepts an action and nothing arrives. Match the symptom here before you change code.

| Symptom | Cause | Fix |
| --- | --- | --- |
| "Couldn't claim your tag. Bad Gateway"; vite logs `http proxy error: /domain/sign … ECONNREFUSED` | the dev server started without `ACCOUNT_SERVICE_TARGET`, so the proxy targets 8060 | restart it with the command in [Bring-up and ports](stack.md#bring-up-and-ports) |
| `fund:sipa` keeps sending empty txs and the wallet never credits | funded an address the wallet isn't waiting on | fund the address from the wallet's copy button |
| Deposit accepted, never credited; resolver logs `broadcast failed … Insufficient fee payer balance` | the resolver's L2 account ran out of fee juice | `pnpm --filter @obsidion/sandbox-env oxide:sandbox:fund-resolver` |
| Registration deposit stuck "Waiting to be swept"; relayer logs `Relay request <id> cannot run now` | the claim expired (`RegistrationController__TermsExpired()`); the ticker runs the chain clock fast | claims are signed with a 24h window (`OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS`); on an older stack, restart and onboard again |
| The wallet refuses to prove a refund (stub circuit) | refund circuits not extracted | [Rebuild after switching branches](stack.md#rebuild-after-switching-branches), step 3 |
| Blank page, or a `SyntaxError` / "sourcemap points to missing source files" | stale `dist` from another branch or pin | [Rebuild after switching branches](stack.md#rebuild-after-switching-branches) |
| Nothing on 5070; `servers.log` says `all mode requires OXIDE_RESOLVER_REDIS_URL` | no redis | start Docker; the launcher runs redis from `packages/tooling/sandbox-env/resolver-service/docker-compose.yml` |
| `relayer (process) DOWN`; `servers.log` says `relayer/dest/main.js is not built` | the vendored aztec-relay has no relayer build | `pnpm --filter @obsidion/aztec-relay-build build:relayer`, then `pnpm sandbox:up` |
| `relayer (process) DOWN`; `servers.log` says `Sanctions screening needs an L1 RPC that supports eth_simulateV1` | an anvil that predates `eth_simulateV1`; the relayer simulates each relay to screen it | update Foundry (`foundryup`); anvil 1.8.5 answers it |
| `relayer (process) DOWN`; `servers.log` says `Cannot load OFAC's sanctions list` | the SDN fixture on 5097 is down, or `OFAC_LIST_URL` names a list the relayer cannot fetch | `pnpm sandbox:up` starts the fixture again |
| A sponsored send that requests a relay reverts on the `RelayLedger`, on a chain that has run many relays | the ClaimFPC's relay balance, 100,000 AZTEC at deploy, is below the relay's max cost; nothing refills it locally | start a fresh chain (`pnpm sandbox:down --wipe && pnpm sandbox:up`) |
| Deposits, withdrawals and moves stop on a stack that has run for about three hours; the wallet or the relayer logs `requested block range is out of bounds` for `eth_feeHistory` | both price a relay's claim from a day of L1 base fees (aztec-relay's `claimBaseFee`), and anvil keeps those of its last 2,048 blocks; the ticker makes about 580 an hour | start a fresh chain (`pnpm sandbox:down --wipe && pnpm sandbox:up`) |
| `fund:sipa` errors `at/below deposit fee` | amount under the 0.25 DAI fee | raise `--amount`, or pass `--allowBelowFee` |
| `no wallet is registered as "<tag>.sandbox.oxide"` | tag never claimed, or a different handle | check the handle, or pass `--sipa <address>` |
| Withdrawal burns, nothing lands on L1; relayer logs `The Oxide finalization signature of relay request <id> cannot be added now` | the mock enclave is down or not registered on the `TeeRegistry` | `pnpm sandbox:up` starts it and registers it |
| Deposits, messages and withdrawals hang with no error | nothing produces L2 blocks; the relayer runs a withdrawal only once its burn's checkpoint is proven | `pnpm --filter @obsidion/sandbox-env sandbox:drive-blocks` (`AZTEC_NODE_URL=http://localhost:8081` for rollup 2) |
| Onboarding reverts `AA23` | anvil without the P256 precompile | restart anvil with `--odyssey` (Foundry ≤1.3) or `--hardfork osaka` |
| Services point at dead contracts after a chain restart | stale generated manifest | start a fresh chain (`pnpm sandbox:down --wipe && pnpm sandbox:up`) |
| After login to a v5 source, `Failed to fetch dynamically imported module` for `generations/v5/index.js`; vite warned `The Aztec v5 source generation is not built` | no v5 bundle in this checkout, so the dev server returns the HTML page for the import | fetch or build the bundle, then restart the dev server with `REQUIRE_SOURCE_GENERATIONS=true` (it reads the bundle only at startup); see [Local migration setup](migration.md#local-migration-setup) |
| The public URL answers `Blocked request. This host ("…") is not allowed` | `SANDBOX_PUBLIC_ORIGIN` is unset or names another host | [Serve the wallet at a public URL](public-url.md), step 2 |
| At the public URL, passkey creation fails with `SecurityError` about the RP ID | the page is open at a host other than `SANDBOX_PUBLIC_ORIGIN`, such as `localhost` | open the URL `SANDBOX_PUBLIC_ORIGIN` names |
| With `SANDBOX_PUBLIC_ORIGIN` set, the dev server stops with `VITE_PASSKEY_RP_ID "…" conflicts with local: expected localhost` | passkey-web's `dist` predates the local RP rule; the vite config loads it once per process | `pnpm build:passkey-web`, then stop the dev server and start it again |
| `oxide:sandbox:deploy` fails `ERR_MODULE_NOT_FOUND` for `noir-contracts.js/dest/Broadcaster.js` | the generated Oxide bindings are absent; `build:tooling` does not build them | `pnpm sandbox:up`, whose step 3 builds them |
