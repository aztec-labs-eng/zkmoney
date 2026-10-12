---
title: Sandbox End-to-End Runbook
---

# Sandbox end-to-end runbook

How to exercise a wallet feature against the local sandbox — a real Anvil L1, a real Aztec node, the real oxide contract stack and the real backend services — rather than the web wallet's `?demo=` fixtures. Demo mode proves the UI renders; only this stack proves the transaction wiring.

Swap-on-withdraw is the worked example in §6 because it touches every layer at once (browser PXE → L2 burn → portal → L1 escrow → Uniswap). Any other feature reuses §1–§5 and swaps in its own §6.

## 1. Prerequisites

### Email paylink withdrawals

Run `CLAIMFPC_GAS_REPORT=1 pnpm test:sandbox test/fpc/claimFpcPaylinkExit.sandbox.test.ts` from `packages/sdk` to exercise direct/email voucher creation, account-free email cash-out and registered email withdrawal. Both email burns are finalized through the production finalization builder against the real portal and plain withdrawal executor, with exact recipient ERC20 balance deltas asserted. The gas recorder updates the measured table from actual sponsored sends. Run `pnpm test:sandbox test/paylink/email/l1-claim.sandbox.test.ts` separately: its recipient PXE enables real proving and tests a genuine proof for address A against destination B through a low-level interaction that bypasses the SDK guard.

For the browser smoke, use a permitted Google account and a client ID accepted by the link's bound registry. Create a vouchered email link, open it in a browser without a zk.money account, enter an Ethereum address, verify with Google and confirm. Observe the withdrawal reach `done` and compare the recipient's ERC20 balance before/after: the delta must equal escrow amount minus tips. Repeat with a signed-in recipient and an unvouchered email link. A mocked OAuth result, successful unit test or L2 burn log alone does not establish Ethereum delivery.

Also check wrong email, popup cancellation, editing the address after verification, closing during proof generation, and reopening the link after mining. Before final confirmation these must not consume the escrow/voucher; after mining the reopened link must show the saved withdrawal. Keep JWTs and proof material out of logs and screenshots. The existing `pnpm test:e2e:payments` suite covers the surrounding direct-paylink and email-refund flows, but does not automate Google login.

| Tool | Why | Check |
| --- | --- | --- |
| Foundry (`anvil`, `cast`) | L1, with the P256 precompile at `0x100` — onboarding reverts `AA23` without it | `anvil --version` |
| Aztec CLI at the repo's pin | the node, `aztec-nargo`, `@aztec/builder` must all match | `node -p "require('./packages/tooling/sandbox-env/package.json').dependencies['@aztec/aztec.js']"` |
| Docker | postgres for account-service and zkmoney-api, redis for the resolver's CCIP gateway rate-limiter (which fails closed) | `docker ps` |
| `jq` | reading the manifest in the verification steps | `jq --version` |

## 2. Bring the stack up

```shell
cd <repo>
pnpm sandbox:up
```

Roughly 5–10 minutes cold (the vendored oxide build dominates), well under a minute warm. Logs land in `/tmp/webwallet-sandbox-logs/`.

`--force-deploy` only works on a chain with no surviving manifest. For a cold redeploy:

```shell
pnpm sandbox:down --wipe
pnpm sandbox:up
```

What comes up:

| Port | Service | Gates |
| --- | --- | --- |
| 8545 | anvil (P256) | everything L1 |
| 8080 | aztec local network | everything L2 |
| 8082 | address-registry | contract addresses + the oxide manifest |
| 5060 | account-service | onboarding, gasless tag claim |
| 5070 | resolver-service | SIPA address resolution **and** the broadcast that makes a deposit sweepable |
| 6379 | resolver redis | the gateway's rate limiter; no redis, no resolves |
| 5071 | mock TEE enclave | TEE-signed sends, withdrawal finalization |
| 5090 | zkmoney-api | analytics ingest |
| 5097 | sanctions fixture | a one-address OFAC SDN list the relayer and resolver screen against instead of downloading the real 29MB one; set `OXIDE_RELAYER_SDN_URL` / `OXIDE_RESOLVER_SDN_URL` to override |
| — | oxide-relayer | executes the L1 operations broadcast on L2: SIPA sweeps, withdrawal releases, swap-escrow deploys |

## 2b. Testing a branch: rebuild before you bring the stack up

`sandbox:up` deploys and runs; it does not rebuild the workspace TypeScript. Switching to the branch under test is therefore not enough — the sandbox comes up green against whatever `dist/` was left behind, and the mismatch surfaces far away: a blank page, a `SyntaxError` naming a module you never touched, or vite warning that a sourcemap "points to missing source files".

Two build trees go stale, for different reasons.

**The workspace packages.** Nothing in the bring-up rebuilds them, and the web wallet loads `@obsidion/sdk` from `packages/sdk/dist`. Build the chain from the deepest package that changed — each one wipes its own `dist`, but only its own, so building `front-core` alone leaves a stale `sdk` underneath it:

```shell
pnpm --filter @obsidion/sdk build         # core → contracts → sdk
pnpm --filter @obsidion/front-core build
```

**The vendored oxide packages.** These rebuild only when `vendor/oxide` moves, keyed on a SHA stamp. Switching branches usually moves the pin, so `pnpm sandbox:up` handles it — but if you interrupted a build mid-way, or changed the pin without running the build, force one full pass:

```shell
rm -f vendor/oxide/l1-contracts/out/.vendor-sha
node scripts/build-oxide-tee.mjs
```

Then restart the vite dev server. It caches resolved dependencies, so use `pnpm dev --force` if the warnings survive a plain restart.

## 3. Assert the stack is actually healthy

`sandbox:up` waits for the services launcher to reach steady state, then prints an endpoint summary and exits non-zero if anything is missing — so a clean exit is already the assertion. Steady state includes one successful resolver `/health` answer, which says the process was up at that instant and nothing more. A resolver that dies at boot fails the launcher within seconds and names itself in `servers.log`. Re-check at any time:

```shell
for p in 8082/health 5060/health 5070/health 5090/health; do
  printf '%-16s %s\n' "$p" "$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://localhost:$p)"
done
pgrep -f oxide-relayer.js >/dev/null && echo "relayer      up" || echo "relayer      DOWN"
```

All five must be up before you deposit anything. A dead resolver or relayer does not surface in the UI: the deposit is accepted, the address is generated, and the money simply never arrives.

Sandbox contract addresses live in `packages/backend/address-registry/deployed-contracts.sandbox.json`, which is gitignored and merged over the tracked ledger by address-registry. If the wallet reports no contracts, check that file exists and re-run the deploy — it is idempotent.

## 4. Onboard a wallet

```shell
pnpm --dir packages/web-wallet dev
```

Go straight to **<http://localhost:5173/claim>** — not `/`. On a fresh sandbox the root URL opens a passkey prompt that offers to *use* a passkey, and there is none yet:

1. Dismiss the passkey prompt if it appears.
2. Open `http://localhost:5173/claim`.
3. Enter an unused handle. **Write it down — it is the `--tag` in the next step.**
4. **Unlock access** → **Create account**.
5. The browser should now offer to *create and save* a passkey, not to match an existing one.

## 5. Fund the wallet with DAI

The sandbox's L1 token is a `TestERC20` deployed as `DAI`, 18 decimals — the same asset the wallet calls DAI everywhere. Two ways in:

**From the CLI (no browser wallet, no MetaMask setup) — preferred:**

```shell
pnpm fund:sipa --tag <your-handle> --amount 1000
```

This resolves `<handle>.sandbox.oxide` through the registry's CCIP gateway, mints the test DAI, transfers it to the resolved SIPA deposit address, then drives L2 blocks until the relayer has swept it. Because the *resolver* derived the address, it is already watched — the wallet does not need to have published one.

Expect roughly, in order: the resolver logs `broadcast sipa 0x…`, the relayer logs `deposit_sweep_confirmed`, and the wallet credits the deposit less the 0.25 DAI protocol fee. One to two minutes end to end.

**From the UI:** Receive → Deposit from wallet. Sandbox mints on your behalf, but the mint is minter-gated, so the connected browser wallet must be Anvil account #0 (`0xf39F…2266`, key `0xac09…ff80`) on chain 31337.

Verify the credit:

```shell
TOKEN=$(jq -r '.deployments[-1].token' packages/backend/config-service/generated/oxide/sandbox.json)
cast call "$TOKEN" 'balanceOf(address)(uint256)' <SIPA_ADDRESS> --rpc-url http://127.0.0.1:8545  # 0 once swept
```

and confirm the balance in the app.

## 6. Worked example: swap-on-withdraw

In the wallet: **Withdraw** → L1 recipient → **Receive as** USDC, USDT or ETH → wait for the live estimate → confirm.

Sandbox rates, applied to the **swap input** — not the amount you typed:

| Receive as | Rate |
| --- | --- |
| USDC, USDT | swap input × 0.99 (the mock 3pool) |
| ETH | swap input × 0.99 × 1/3000 (the mock 3pool, then the mock router at the $3,000 feed stub) |
| DAI | 1:1, direct withdrawal, no escrow |

The withdrawal names a counterfactual `SwapEscrow` as its payload's recipient, and the same L2 tx broadcasts the release paired with the escrow's swap operation; deploying that escrow is what runs the swap and pays out on L1. The record's `swapRelayerTip` is the committed tip and `swapEstimatedOut` the simulated output; the e2e (`e2e/bridge/withdraw-swap.spec.ts`) holds L1 to both — the escrow's DAI transfer to the tip recipient must equal the tip, and the recipient's output gain the estimate.

### Finishing the swap by hand (fallback)

Expect the relayer to complete the swap on its own within a couple of L1-operation polls (30s each) of the release, taking the committed tip. Confirm that first — `EscrowExecuted` on the factory, per **Verify the L1 payout** below — and only reach for the script if it has not fired.

The relayer can only do that because the sandbox deploy etches a mock ETH/USD feed at the mainnet Chainlink proxy address answering $1 (`etchRelayerPriceFeed` in `deploySandboxOxide.ts`). `l1-operations` enforce a USD gas floor with **no** `--allow-unprofitable` bypass, and the relayer's ChainlinkPriceOracle prices any devnet chain with that mainnet address: without code there every swap operation defers with `evaluation_error`. The wallet prices the tip off the escrow's own feed ($3,000 on the sandbox), so its tip clears the relayer's $1 floor by a wide margin here; on mainnet both read the same Chainlink proxy. A tip below the relayer's floor is deferred as `unprofitable` and re-quoted every poll — it delays the swap, it never fails it, and a self-run (below) still pays out. On a stack deployed before the etch existed, the escape hatch below is how a stuck escrow gets finished.

`deployAndExecute` is permissionless and pays its caller the tip, so this is the same self-execution path a user has in production — nothing is stranded, because anyone can run it and keep the tip. In the wallet the same path is the **Run swap manually** button a swap withdrawal's row offers once its escrow has waited five minutes; an escrow whose swap can never fill offers **Recover** instead (see `docs/bridge/withdrawals.md`). The script below is for a sandbox whose browser has no injected L1 wallet.

A no-op tells you the escrow was not funded when you called: `ESCROW_DAI: 0`, no swap, and on the ETH route a negative `SWAP_OUTPUT_DELTA` that is just the gas you spent. Either the release has not landed yet, or the relayer already swept it.

Read the escrow arguments the wallet committed to — in the DevTools console of an e2e build, `await __zkmWalletStorage.read("obsidion.<id>.@obsidion/withdrawals/records")` (the wallet database `wallet_<rollupVersion>` on OPFS holds it) — and take `recipient`, `swapRecoveryCommitment`, `swapNonce`, `swapRelayerTip` and `swapOutput` from the record. The tip is the record's, not a constant: the escrow address commits to it, so any other value derives a different, unfunded escrow. Then:

```shell
cd packages/tooling/sandbox-env
pnpm exec tsx scripts/executeSandboxSwapEscrow.ts <swapOutput> <recipient> <swapRecoveryCommitment> <swapRelayerTip> <swapNonce> [swapDaiForGas] [swapMinEthForGas]
```

The arguments are the record's fields under their own names, so they transcribe straight across — `swapOutput` is `USDC`, `USDT` or `ETH`; pass `swapDaiForGas` and `swapMinEthForGas` when the record has them. The script runs the `swapEscrowFactoryV2` factory, so it cannot finish a record without `swapEscrowLayout: "v2"`. Run it through `pnpm exec`: `tsx` is a `@obsidion/sandbox-env` dependency, not a global binary.

It prints `SWAP_OUTPUT_DELTA: <raw units>` — the recipient's output-token gain — and `RELAYER_TIP_PAID: <raw units>`, the DAI the escrow paid the sending account, which is the record's `swapRelayerTip` exactly. Point `recipient` at an address you are not also signing from: the script sends from Anvil account #0, so on the ETH route naming that same account makes the delta read low by the gas it just spent.

### Verify the L1 payout independently

Run these from the **repo root** — the manifest path is root-relative, unlike the `cd packages/tooling/sandbox-env` block above.

Pick an L1 recipient you are not otherwise using — Anvil account #1, `0x70997970C51812dc3A010C7d01b50e0d17dc79C8`, is what the browser e2e uses. Anvil account #0 is unusable as a proof: it publishes L2 blocks, so it spends far more gas per minute than a swap pays out, and on this sandbox it is also the relayer being tipped. Its balance moves for three unrelated reasons at once.

The authoritative check is the execution itself, and it holds for any recipient:

```shell
RPC=http://127.0.0.1:8545
FACTORY=$(jq -r '.deployments[-1].swapEscrowFactoryV2' packages/backend/config-service/generated/oxide/sandbox.json)

# Did the swap run at all, and against which escrow?
cast logs --from-block 0 --address "$FACTORY" 'EscrowExecuted(address,address)' --rpc-url $RPC

# What the escrow actually paid out — the internal transfer, not an inferred balance delta.
cast run <EXECUTION_TX> --rpc-url $RPC | grep -E 'fallback\{value|transfer\('
```

The ETH route pays with a plain call, so it emits no log and shows up only in the trace, as `<RECIPIENT>::fallback{value: …}`. The stables show a `Transfer` to the recipient. Either way the DAI leg of the same trace tells you the swap input, which should be your typed amount minus the record's `swapRelayerTip`, and the DAI `Transfer` from the escrow to the tip recipient is that tip to the wei.

With an idle recipient, the balance reads are then a valid cross-check:

```shell
IMPL=$(cast call "$FACTORY" 'IMPLEMENTATION()(address)' --rpc-url $RPC)
USDC=$(cast call "$IMPL" 'USDC()(address)' --rpc-url $RPC)
USDT=$(cast call "$IMPL" 'USDT()(address)' --rpc-url $RPC)

cast call "$USDC" 'balanceOf(address)(uint256)' <RECIPIENT> --rpc-url $RPC
cast call "$USDT" 'balanceOf(address)(uint256)' <RECIPIENT> --rpc-url $RPC
cast balance <RECIPIENT> --rpc-url $RPC   # ETH route
```

## 6b. Worked example: migrate from a frozen portal

The wallet refunds the user's notes from a frozen portal and settles them on the current one. Start from a wiped sandbox, so that the portal you freeze is the one the mock enclave co-signs refunds for.

1. `pnpm sandbox:down --wipe && pnpm sandbox:up`
2. `pnpm --filter @obsidion/oxide-build build:refund-circuits`. A plain build leaves stub refund circuits, and the wallet refuses to prove with them.
3. Onboard (§4) and fund (§5).
4. Create a payment link for $20. A deposit stays a deposit until a spend consumes it, and a frozen-notes refund covers notes only. The registration remainder is smaller than $20, so the link must consume the funding deposit, which leaves about $90 of change as a note. A smaller spend can consume only the remainder and leave the funding deposit unrefundable here.
5. `OXIDE_SANDBOX_METADATA_MIGRATION=1 pnpm --filter @obsidion/sandbox-env oxide:sandbox:roll-portal`. This retires portal A, deploys B and points the wallet at B. The flag publishes B's metadata-update SIPA, which routes the migration through the metadata flow; without it, as on staging, the wallet migrates intra-rollup.
6. `pnpm --filter @obsidion/sandbox-env oxide:sandbox:freeze-portal`. It waits until the funds are in a proven block, then freezes A as its owner. `--after-tx <L2 tx hash>` waits on one send instead of the L2 tip.
7. Reload the wallet. The migration dialog offers to move the funds; approve with the passkey. B's relayer executes `refundFrozenNotes` on A, and the SIPA lands on B.
8. Reload again. There is no migration prompt.

B's balance is the refunded notes less one relayer tip per refund, the metadata fee, and an ordinary deposit fee for each remainder. On a local run each refund proof took about five seconds in headless Chromium, the migration settled 48 seconds after **Move funds**, and the funds reached B about two minutes later. The open payment link stays on A; the dialog lists it. Unspent deposits on A are not refunded by this flow. The automated equivalent is `METADATA_FROZEN_SOURCE=1 pnpm test:e2e:metadata-settlement` in `packages/front-core`.

## 6c. Cut over to a second rollup with the source frozen

Brings up a second rollup on the sandbox's anvil and moves the sandbox onto it, with portal A frozen on the first. The user then signs in on rollup 2 with an account still bound to rollup 1, and the wallet refunds A's notes through rollup 1's node and the browser's rollup 1 store. The automated two-rollup migration is the `two-rollup-frozen` mode of `pnpm test:e2e:metadata-settlement` in `packages/front-core`.

1. Steps 1–4 of §6b.
2. `packages/tooling/sandbox-env/scripts/destinationRollup.sh &` starts rollup 2 with its own L1 deployment: node on :8081, admin API on :8881.
3. `AZTEC_NODE_URL=http://localhost:8081 AZTEC_NODE_ADMIN_URL=http://localhost:8881 OXIDE_SANDBOX_METADATA_MIGRATION=1 pnpm --filter @obsidion/sandbox-env oxide:sandbox:roll-portal`. B and the Obsidion contracts go on rollup 2. B gets its own NamePortal, because A's relays only to rollup 1. The profile keeps A's version, so the wallet still reaches A's node (:8080). The current relayer runs against :8081 and the historic one against :8080. resolver-service moves to B, with its L2 account deployed and funded on rollup 2, and restarts beside account-service, so both serve rollup 2. The roll refuses to start while the deployer holds a pending bridge claim from rollup 1: a claim names only its recipient, and the recipients have one address on both rollups.
4. `pnpm --filter @obsidion/sandbox-env oxide:sandbox:freeze-portal`, against A's node (the default :8080).
5. `AZTEC_NODE_URL=http://localhost:8081 pnpm --filter @obsidion/sandbox-env sandbox:drive-blocks &` drives rollup 2's blocks.
6. `curl -s localhost:8083/profiles/sandbox.json | jq '.current, (.versions | map_values(.nodeUrl))'` shows the new current version on :8081 beside A's on :8080.
7. Reload the wallet. It has no session on rollup 2, so it opens signed out at `/claim`. Choose **Log in** and approve with the passkey. Sign-in finds the account on rollup 1, and the migration dialog offers to move A's funds.
8. Choose **Move funds**. B's relayer executes `refundFrozenNotes` on A, and the SIPA lands on B.
9. Reload again. There is no migration prompt.

On a local run, steps 2–4 took under three minutes, most of it the roll. Sign-in took one passkey prompt, the migration settled 70 seconds after **Move funds**, and the funds reached B about two minutes later. A later `sandbox:up` regenerates a one-version profile. `sandbox:down` stops both networks.

`pnpm --filter @obsidion/web-wallet test:e2e:qa:two-rollup` runs all of §6c in a browser, the operator steps included, after a fresh `pnpm sandbox:down --wipe && pnpm sandbox:up --no-ticker`.

## 7. Tear down

```shell
pnpm sandbox:down            # keeps chain state; a warm re-up is fast
pnpm sandbox:down --wipe     # drops the manifest, generated .env.sandbox files, relayer sqlite,
                             # resolver data, postgres volumes and logs
```

Teardown exits non-zero when a sandbox port still has a listener, so a shared E2E run reports a stack it could not clean. The check polls for `SANDBOX_PORT_RELEASE_TIMEOUT` seconds (default 10) first, because a killed listener holds its port until the kernel reaps it.

## 8. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Deposit accepted, never credited; resolver logs `broadcast failed … Insufficient fee payer balance` | the resolver's L2 account pays for every SIPA publish (`notify_sipa_recipient` plus its `broadcast_l1_operation_*` calls) from its own fee juice and has run dry | `cd packages/tooling/sandbox-env && pnpm oxide:sandbox:fund-resolver` (idempotent; the bring-up runs it too) |
| Blank page, or a `SyntaxError` / "sourcemap points to missing source files" naming a module you never touched | stale `dist`/`dest` from another branch or oxide pin | §2b — rebuild, then restart vite with `--force` |
| Nothing on 5070; `servers.log` says `all mode requires OXIDE_RESOLVER_REDIS_URL` | no redis for the gateway's rate limiter, which fails closed | start Docker; the launcher runs redis from `packages/tooling/sandbox-env/resolver-service/docker-compose.yml` |
| `servers.log` says `error: unknown option '--env-registry'` | `oxide-relayer/run.sh` has drifted from the vendored relayer CLI | flag rename in `run.sh`; check `runtime/yarn-project/oxide-relayer/src/cli/options.ts` for the current names |
| `fund:sipa` errors `at/below deposit fee` | amount under the 0.25 DAI floor | raise `--amount`, or pass `--allowBelowFee` to test the floor |
| `no wallet is registered as "<tag>.sandbox.oxide"` | tag never claimed, or a different handle | re-check the handle from §4, or pass `--sipa <address>` directly |
| Withdrawal burns but nothing lands on L1; relayer logs `l1_operation_deferred` with `evaluation_error` or `unprofitable` | stack deployed before the relayer price-feed etch (`etchRelayerPriceFeed`) | redeploy (`pnpm sandbox:down --wipe && pnpm sandbox:up`), or execute the escrow by hand per §6 |
| Deposits and messages hang with no error | nothing is producing L2 blocks | `cd packages/tooling/sandbox-env && pnpm sandbox:drive-blocks` |
| Onboarding reverts `AA23` | anvil without the P256 precompile at `0x100` | restart anvil with `--odyssey` (Foundry ≤1.3) or `--hardfork osaka` |
| Services point at dead contracts after a chain restart | stale `sandbox.json` | `pnpm sandbox:down --wipe && pnpm sandbox:up` |
| Registration deposit stuck "Waiting to be swept"; relayer logs `deposit_sweep_deferred` / `gas_estimate_failed` every 30s | the sweep reverts with `RegistrationController__TermsExpired()`: claim deadlines are signed against the chain clock, which the ticker warps ~7x wall speed, so the claim expires minutes after onboarding | the launcher now signs claims with a 24h window (`OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS`, ≈3.4h wall); on an older stack, restart it and re-onboard — an expired claim's SIPA cannot be swept |
