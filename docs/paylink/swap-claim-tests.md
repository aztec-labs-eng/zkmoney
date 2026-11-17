# Paylink claim-to-L1 tests

These tests cover a paylink claimed to an Ethereum address with no manual release: only the running Oxide relayer pays the L1 recipient. A DAI claim burns through the stablecoin withdrawal executor, and the relayer releases it through the executor's subsidy. An ETH claim burns to a swap escrow, and the relayer releases the burn and runs the escrow's swap. Each test requires the exact amount the wallet named to reach a fresh L1 recipient: for DAI the burn less its tips and the executor's fee, for ETH the quoted output, with no DAI left in the escrow. All require the full sandbox from the current branch, including its mock TEE, mock swap router and running relayer.

| Test | Who claims | Route |
| --- | --- | --- |
| `packages/sdk/test/sandbox/paylinkSwap.relayer.test.ts` | An account holder, direct link | ETH through the escrow; DAI through the executor |
| `packages/sdk/test/sandbox/paylinkEmail.relayer.test.ts` | An account holder, email link | DAI through the executor |
| `packages/web-wallet/e2e/paylink-swap/claim.spec.ts` | An account holder in the browser, direct link | ETH through the escrow |
| `packages/web-wallet/e2e/paylink-swap/visitor-claim.spec.ts` | A visitor with no account, paying with the link's voucher | DAI through the executor |

## Run locally

Build the dependencies and start the stack as described in [the sandbox runbook](../sandbox-e2e-runbook.md), then run:

```sh
pnpm --dir packages/web-wallet sandbox:up --no-ticker
pnpm --dir packages/sdk test:paylink-relayer
VITE_PROVER_ENABLED=false pnpm --dir packages/web-wallet test:e2e paylink-swap/
```

`test:paylink-relayer` runs every relayer suite; pass a filename filter (`paylinkEmail`) for one. The email suite proves the pinned zkJWT circuit with noir_js and bb.js, and compiles nothing.

The direct SDK suite creates ECDSA account fixtures and uses a funded ClaimFPC with synthetic NameClaim witnesses. It funds each creator through the real portal, creates the paylink, and submits the sponsored claim, with the escrow's swap broadcast on the ETH route. It checks the published burn and waits for the relayer to pay. This isolates the SDK/TEE/relayer composition from passkeys and onboarding.

The email SDK suite follows the order the web wallet uses before its Google popup: it fixes the payout first, proves a zkJWT bound to it, deploys an `OidcKeyRegistry` seeded with that proof's keys, then creates the email-locked link. Before the burn it checks that the proof is refused for the same payout to another address.

The account-holder Playwright test onboards two browser accounts through the normal registration flow. The recipient opens the creator's link, chooses “Claim to an Ethereum wallet instead”, selects ETH, and confirms. It checks the recipient's ETH balance against the quote persisted on the withdrawal record, and that the swap transaction paid the relayer, from the escrow, exactly the DAI tip on that record, so the link pays for its own swap. It then waits for completion and verifies the link is claimed.

The visitor Playwright test onboards only the creator. A fresh browser context with no account opens the link, chooses “Claim to an Ethereum wallet”, selects DAI, and confirms; the link's voucher pays. It checks the recipient's DAI balance against the terms persisted on the withdrawal record, then reloads the link and expects the page to report the browser's own withdrawal.

## CI and limits

The Web Wallet E2E run schedules the direct SDK suite (`sdk-direct-relayer`) and both Playwright tests (`paylink-swap-claim`, `paylink-swap-visitor`) from `packages/e2e-harness/suites.json`. The email SDK suite is not scheduled (`packages/e2e-harness/src/suites.mjs`); run it by hand. In CI, an email claim's proof bound to the executor's payload is covered by the email voucher exit in `packages/sdk/test/fpc/claimFpcPaylinkExit.sandbox.test.ts`, which the FPC job runs. No test is skipped when infrastructure is missing: it fails with a setup error.

These tests exercise real L1/L2 transactions with sandbox proving settings, the sandbox TEE, and the mock swap router. They do not establish production router liquidity, remote enclave availability, or real-proof performance. The stablecoin withdrawal executor swaps only on Ethereum mainnet, so USDC and USDT claims run on no sandbox, including the mainnet fork in [the sandbox README](../../packages/tooling/sandbox-env/README.md#mainnet-fork), which keeps chain id 31337. The Withdraw screen's swap journey (`packages/web-wallet/e2e/bridge/withdraw-swap.spec.ts`) is disabled, so these paylink tests are the only running journeys through the swap escrow. Visitor email claims are outside this coverage.
