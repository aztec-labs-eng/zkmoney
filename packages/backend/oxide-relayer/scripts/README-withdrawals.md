# oxide-relayer withdrawals mode — operator runbook

How to finalize zero-tip L2→L1 withdrawals with the vendored oxide relayer. Users burn on L2 with both tips zero (`AssertedToken.withdraw`); the relayer, running in `withdrawals` mode against a **funded, configured SubsidyManager we own**, submits `Pool.processWithdrawals*` on L1 and the recipient receives the full amount. The subsidy reimburses the processor's gas (the reward, since tips are zero) — it is separate from the withdrawal amount, so the recipient stays whole. We sponsor only the relayer EOA's Sepolia gas, exactly as for deposit sweeps.

This is a manual/local posture for v1: withdrawals only progress while `run.sh` is running. Continuous hosting is deferred follow-up (same binary, a hosting decision).

## Overview of the two pieces

- **`run.sh`** already passes `--modes deposits,withdrawals` and `--subsidy-manager <live-manifest value>`. The relayer's `--withdrawal-subsidy-manager` falls back to `--subsidy-manager`, so nothing else is needed on the relayer side. `--allow-unprofitable` is **deposit-sweep-only**; the withdrawal profit floor is a hardcoded `0n` and is met by the subsidy, not by any flag.
- **`configure-withdrawal-subsidy.mjs`** is a one-off L1 operator tool that configures the withdraw reward on the SubsidyManager (`setProcessorConfig`) and funds its reserve. It resolves `subsidyManager`/`portal`/`pool` live from the staging manifest — no per-deployment address is baked in.

## Sizing `base` / `max` / reserve in WEI (read this first — the footgun)

The v1 relayer price oracle is an **identity stub**: it prices the reward token 1:1 against wei (`getTokenPrice(v) = v`) and computes gas cost as `gasUnits × getGasPrice() × safetyMultiplier` in wei, fetching `getGasPrice()` **live at every profit poll**. The profit gate is therefore:

```
subsidy(base, in token base-units) − gasCost(in wei) ≥ 0
```

a token amount compared 1:1 against wei. Concretely: a batch modeled at ~150k gas at ~2 gwei costs ≈ `3·10^14` wei, so **`base` must be ≥ ~`3·10^14` base-units** — a large integer of negligible token value.

**The 10^18× footgun:** a whole-token-looking `base` **never clears the gate and withdrawals silently never finalize**. For 6-decimal staging USDC, `1000000` (= 1 whole USDC) is ~10^8× too small. Do **not** think in whole tokens here — think in wei-scale base-units. The configure script refuses a `base` below `10^12` to catch this, and prints `base`/`max` in both raw units and whole-token equivalent so an accidental whole-token value is obvious.

**Worst-case, not spot:** `getGasPrice()` is live but `base` is a fixed `setProcessorConfig` constant with no auto-adjust. A sustained Sepolia base-fee rise above `base / (gas × safety)` silently re-closes the gate. Size `base` against a **worst-case gas ceiling** (a high `maxFeePerGas` × the relayer's `gasSafetyMultiplier`), not a spot reading, and monitor the relayer's "deferred as unprofitable" logging so a gas-driven stall is visible before users see the in-app `delayed` state.

**`max ≥ base`.** With zero tips the computed subsidy is `min(base, max)`, so a `max` below `base` caps the payout and can re-introduce the same "never clears" failure.

**Reserve sizing.** `_computeSubsidy` is budget-gated on `TOKEN.balanceOf(subsidyManager)` — a reserve below the computed subsidy pays out `0` and the withdrawal stalls (the same "reserve dry → silent stall" class as the deposit RPC bug). **`Pool.processWithdrawals*` is permissionless** (reward → `msg.sender`), so any third party can finalize our withdrawals and draw the reserve. Fund `reserve ≥ base × expected concurrency` **plus headroom for third-party processors** — do not assume only our own relayer draws it. Monitor the reserve balance.

## Owner-key handling

The SubsidyManager owner key is a **broad-authority** staging key (it also owns the Pool and can mint staging USDC). Treat it as staging-scoped and:

- Provide it **via env var only** (`SUBSIDY_OWNER_PRIVATE_KEY`) — **never** a CLI arg (keeps it out of shell history / process listings). Put it in the gitignored `.env` (the script loads that file) rather than `export`-ing it interactively.
- Keep it **distinct** from the relayer's disposable `L1_PRIVATE_KEY`.
- The script verifies `SubsidyManager.owner()` equals the key's address **before any write** and aborts otherwise.

## Run order

1. **Configure + fund (owner key), read-only first:**
   ```sh
   # dry read-only report: owner(), TOKEN(), decimals, current $processorConfig, reserve balance
   node scripts/configure-withdrawal-subsidy.mjs
   ```
   Confirm `owner()` is the key you hold and `TOKEN()` is the mintable staging USDC before funding.
   ```sh
   # write path (env carries the values + the secret):
   #   SUBSIDY_OWNER_PRIVATE_KEY=0x…   (env only)
   #   SUBSIDY_BASE_WEI=…  SUBSIDY_MAX_WEI=…   (wei-scale; max ≥ base)
   #   SUBSIDY_RESERVE_WEI=…  SUBSIDY_FUND_METHOD=mint   (optional funding)
   node scripts/configure-withdrawal-subsidy.mjs --execute
   ```
   It calls `setProcessorConfig(withdrawSelector, base, 0, max)`, optionally funds the reserve, then reads back the config + `balanceOf` to verify.

2. **Run the relayer around/before the burn** (see cursor note): from `packages/backend/oxide-relayer/` with a gas-funded `L1_PRIVATE_KEY`:
   ```sh
   ./run.sh                     # --modes deposits,withdrawals is built in
   ```

## No dry-run for withdrawals submission

There is **no discovery-only (submission-disabled) withdrawal mode**. Withdrawals mode starts only when `modes.includes('withdrawals') && !disableSubmission && signer`, so enabling withdrawals means **live L1 submission with a funded signer**. `pnpm start:dry` / `--disable-submission true` disables *all* submission (it will not finalize withdrawals). Run the withdrawal smoke against staging with a funded staging EOA, eyes-on.

## Discovery cursor + missed-withdrawal recovery

The relayer seeds its withdrawal-discovery cursor **once at the node's proven block on startup and does not scan earlier blocks**. Consequences:

- **Run order matters:** start the relayer **before or around** the burn so the burn's block is at/after the seed. A withdrawal published *below* the seed is not auto-discovered.
- **There is no client-side recovery** for a missed withdrawal — the funds are safe and the withdrawal stays finalizable forever from the public published-withdrawal log, but only an operator can drive it. Recovery is operator-side:
  - reset the relayer's state DB / cursor to a block **below** the burn block (the sqlite path is `runtime/oxide-relayer.<deployment>.sqlite3`; the DB is deployment-scoped and refuses cross-deployment reuse) and restart so discovery re-scans from there, **or**
  - manually finalize from the published log (any third party can submit `Pool.processWithdrawals*`).
- A stalled but mined+published withdrawal (relayer not running, dry reserve, gas spike) surfaces in-app as the non-terminal **`delayed`** state, never `failed` — funds are safe and it completes once finalization resumes.

## The withdraw selector

The subsidy reward is keyed by the TEEPortal `withdraw` function selector `0x35e066cc`. The script derives it at runtime from an inline ABI fragment and asserts it against that known-good value (the vendored `WITHDRAW_OPERATION_SELECTOR`); a drift aborts before any write. Note the canonical signature wraps the args tuple: `withdraw(((address,uint256,uint256,uint256,uint256),uint256,uint256,bytes32[],uint256,bytes32,bytes))` — a flat/mis-parenthesized signature yields a different, wrong selector.
