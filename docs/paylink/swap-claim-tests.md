# Paylink swap tests

These tests cover a paylink claimed to an Ethereum address through a swap escrow: a direct link by a user with an account and by a visitor with none, and an email-locked link by a user with an account. The SDK tests claim USDC; the Playwright tests claim ETH, since the wallet pays USDC through the stablecoin withdrawal executor, which swaps only on mainnet DAI. All require the full sandbox from the current branch, including its mock TEE, mock swap router, and running Oxide relayer. Neither test manually finalizes the withdrawal or executes the escrow. Success requires the exact quoted amount to reach a fresh L1 recipient and no DAI to remain in the swap escrow.

## Run locally

Build the dependencies and start the stack as described in [the sandbox runbook](../sandbox-e2e-runbook.md), then run:

```sh
pnpm --dir packages/web-wallet sandbox:up --no-ticker
pnpm --dir packages/sdk test:paylink-relayer
VITE_PROVER_ENABLED=false pnpm --dir packages/web-wallet test:e2e paylink-swap/
```

`test:paylink-relayer` runs both SDK suites; pass a filename filter (`paylinkEmailSwap`) for one. The email suite proves the pinned zkJWT circuit with noir_js and bb.js, and compiles nothing.

The SDK test creates two ECDSA account fixtures and uses a funded ClaimFPC with synthetic NameClaim witnesses. It funds the creator through the real portal, creates the paylink, and submits the sponsored claim plus swap broadcast in the same L2 transaction. It checks the published burn and waits for the external relayer to deliver the USDC. This isolates the SDK/TEE/relayer composition from passkeys and onboarding.

The email SDK test follows the order the web wallet uses before its Google popup: it plans the swap leg first, proves a zkJWT bound to the leg's escrow, deploys an `OidcKeyRegistry` seeded with that proof's keys, then creates the email-locked link and submits the sponsored claim plus swap broadcast. Before the burn it checks that the escrow-bound proof is refused for the wallet the swap pays out to. The balance and escrow checks are the direct test's.

The account-holder Playwright test onboards two separate browser accounts through the normal registration flow. The recipient opens the creator's link, chooses “Withdraw to Ethereum instead”, selects ETH, and confirms. It checks the recipient's L1 balance against the displayed quote persisted on the withdrawal record, waits for completion, and verifies the link is claimed.

The visitor Playwright test onboards only the creator. A fresh browser context with no account opens the link, chooses “Withdraw to Ethereum”, selects ETH, and confirms; the link's voucher pays. It makes the same balance and escrow checks, then reloads the link and expects the page to report the browser's own withdrawal.

## CI and limits

The `paylink swap` Web Wallet E2E shard runs the direct SDK test and both Playwright tests on its fresh sandbox; the `paylink swap email` shard runs the email SDK test alone, keeping its zkJWT prove off the first shard's clock. The SDK tests use a separate Vitest configuration because the normal SDK jobs do not launch the external relayer. Neither test is skipped when infrastructure is missing: it fails with a setup error. SDK output is included in the shard's sandbox log artifact.

These tests exercise real L1/L2 transactions with sandbox proving settings, the sandbox TEE, and the mock swap router. They do not establish production router liquidity, remote enclave availability, or real-proof performance. Staging still needs a small account-holder claim against its actual router and enclave. Visitor email claims, USDT, and the stablecoin withdrawal executor's swaps are outside this coverage.
