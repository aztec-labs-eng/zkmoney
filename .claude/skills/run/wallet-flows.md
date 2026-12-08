# Wallet flows on the sandbox

Run a wallet feature against the local sandbox: real anvil L1, real Aztec node, real oxide contracts and backend services. Demo mode (`?demo=`) only proves the UI renders. Run shell commands from the repo root, and open the wallet at <http://localhost:5173>.

## Onboard

1. Open `http://localhost:5173/claim/<handle>`. Write the handle down.
2. **Unlock access** → **Deposit** → create the passkey. On a laptop the browser offers a phone or a security key; either works.
3. **Continue** → copy the deposit address with the wallet's copy button.
4. Fund the registration deposit (15 DAI standard; 5 DAI for an earned tag):
   ```shell
   pnpm fund:sipa --sipa <deposit address> --amount 15
   ```
   It prints `sendEmptyTx` lines while it drives blocks until the sweep; that is expected. What the registration fee leaves is a deposit to the account; a frozen-source migration refunds it like any other.
5. **All set!** → **Help improve zk.money** → **No thanks** → Home.

## Fund

```shell
pnpm fund:sipa --tag <handle> --amount 100
```

It resolves the tag's SIPA, mints test DAI to it and drives blocks until the relayer sweeps it: one to two minutes. The wallet credits the amount less the 0.25 DAI deposit fee. Alternatively, in the wallet: **Receive** → **Deposit from wallet**, with the browser wallet on anvil account #0 (`0xf39F…2266`), chain 31337. The mint is minter-gated.

`fund:sipa` runs `pnpm oxide:sandbox:fund-sipa` in `packages/tooling/sandbox-env`. With `--sipa <address> --amount <tokens>` it mints the local sandbox DAI (`MintableToken`) to the sandbox token-owner EOA, transfers it to the SIPA address, and checks that the amount is above the deposit fee of the manifest forwarding table's deposit row. `--asset sUSDS` funds the sUSDS row instead: it mints the vault's asset (USDS), approves the vault and deposits it for the SIPA, so the SIPA receives the shares, and checks the amount against the sUSDS row's fee. It reads the token and table addresses from the generated sandbox manifest, so no MetaMask custom network is needed. `pnpm oxide:sandbox:fund-resolver` tops up the resolver's L2 account, which pays for every `broadcast_sipa`.

## Worked example: swap-on-withdraw

1. **Withdraw** → L1 recipient → **Receive as** USDC, USDT or ETH → wait for the estimate → confirm. Use a recipient you don't sign with, such as anvil #1 (`0x70997970C51812dc3A010C7d01b50e0d17dc79C8`). Anvil #0 publishes blocks and is the tipped relayer, so its balance moves for unrelated reasons.
2. Expect the relayer to run the swap within a couple of 30 s polls of the release.

| Receive as | Sandbox rate, applied to the swap input (amount less the record's `swapRelayerTip`) |
| --- | --- |
| USDC, USDT | × 0.99 (mock 3pool) |
| ETH | × 0.99 × 1/3000 (mock 3pool, then the mock router at the $3,000 feed stub) |
| DAI | 1:1, direct withdrawal, no escrow |

3. Verify the payout:
   ```shell
   RPC=http://127.0.0.1:8545
   FACTORY=$(jq -r '.deployments[-1].swapEscrowFactoryV2' packages/backend/config-service/generated/oxide/sandbox.json)
   cast logs --from-block 0 --address "$FACTORY" 'EscrowExecuted(address,address)' --rpc-url $RPC
   cast run <EXECUTION_TX> --rpc-url $RPC | grep -E 'fallback\{value|transfer\('
   ```
   ETH pays with a plain call (`<RECIPIENT>::fallback{value: …}` in the trace); stables show a `Transfer`. The DAI transfer to the tip recipient equals `swapRelayerTip`.

**If the swap does not run.** The escrow is permissionless; the wallet's **Run swap manually** does the same after five minutes. Read the record in the DevTools console of an e2e build with `await __zkmWalletStorage.read("obsidion.<id>.acct/withdrawals/<localId>")` (the keys are listed by `__zkmWalletStorage.keys()`), then:

```shell
pnpm --filter @obsidion/sandbox-env exec tsx scripts/executeSandboxSwapEscrow.ts <swapOutput> <recipient> <swapRecoveryCommitment> <swapRelayerTip> <swapNonce>
```

It needs `swapEscrowLayout: "v2"` and prints `SWAP_OUTPUT_DELTA` and `RELAYER_TIP_PAID`. `ESCROW_DAI: 0` means the release has not landed or the relayer already ran it. The automated check is `e2e/bridge/withdraw-swap.spec.ts`.

## Email paylink contracts

The wallet makes and claims no email link; the email contracts stay on chain until a ClaimFPC roll, and the ClaimFPC suite still measures them. `CLAIMFPC_GAS_REPORT=1 pnpm --filter @obsidion/sdk test:sandbox test/fpc/claimFpcPaylinkExit.sandbox.test.ts` covers direct and email voucher creation, account-free email cash-out and registered email withdrawal at the contract level, and asserts exact recipient ERC20 deltas.

## The web-wallet e2e suite

Run these from `packages/web-wallet/`, against the sandbox profile the stack serves on 8083:

```shell
pnpm test:e2e                           # headless, the whole suite
pnpm test:e2e:onboarding                # one folder (also :payments, :bridge, :migration, :savings)
pnpm test:e2e bridge/withdraw.spec      # one spec
```

Specs live under `e2e/` in one folder per rail. Shared helpers for chain control, L1 funding, onboarding and balance reads live in `e2e/support/` and hold no specs of their own.

| Folder | Rail |
| --- | --- |
| `onboarding/` | PXE boot and route guards, the invitation page's states, the deposit-funded claim, a fault at every registration phase boundary, the analytics consent gate |
| `payments/` | Paylinks (create/claim/reclaim), a sponsored send to a @tag resolved from the Registry, payment-request links read by an account-less browser |
| `bridge/` | L1→L2 deposits over a one-time SIPA address, and L2→L1 withdrawal — direct, and swapped to another output — through to the L1 credit |
| `migration/` | Funds left on a retired deployment, and the modal that will not stay dismissed until they move |

Every spec runs against the live sandbox: real passkeys (a PRF-capable virtual authenticator over CDP), real contracts, a real relayer. Nothing is stubbed except in-browser proving on CI, which is upstream's to cover. Where a spec needs the chain to move it says so: `e2e/support/chain.ts` mines blocks and warps time over the node's debug RPC rather than sleeping.

To watch a run:

```shell
pnpm test:e2e:ui                        # Playwright UI: timeline + DOM snapshot per step
pnpm test:e2e:headed                    # real browser window, full suite
pnpm test:e2e:headed payments/paylink   # ...one spec
E2E_SLOW_MO=250 pnpm test:e2e:headed    # pad every action so the UI is readable
pnpm test:e2e:debug                     # Playwright Inspector, step through
pnpm test:e2e:report                    # open the HTML report from the last run
```

Local runs leave an HTML report in `playwright-report/`; a failing test also keeps a trace, a video and a screenshot under `test-results/` (open one with `pnpm exec playwright show-trace <trace.zip>`). Retries are off: a red is a bug to fix, so the first failure has to carry enough evidence to diagnose it.

`PW_REUSE_SERVER=1` reuses whatever already serves the port instead of rebuilding. Use it while you iterate on a spec, and drop it once you touch app source or a contract artifact.

A sandbox that has been up a while has a chain clock behind wall time (it only advances when a block is mined), which makes every registration open already expired. Local global setup warps the chain up to now before the first spec.
