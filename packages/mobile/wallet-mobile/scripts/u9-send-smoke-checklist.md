# U9 — live send-smoke runbook (R2a)

Prove the wallet boots against oxide's live v4 Sepolia (`dev.json`), holds a spendable L2
balance, and completes a private send via the Sponsor FPC on the live rollup — while
`staging.json` still resolves and passes the release guards.

This run is **user-coordinated**: it needs a physical device, live Sepolia + oxide infra, and a
funded L2 account. The funding split is: the L1 deposit runs **off-device** (the `u9:fund`
script); `store_unclaimed_deposit` runs **on the phone** (the U9 panel). See the mechanics in the
SP1 execution-state notes.

## Prerequisites

- A **throwaway** Sepolia EOA with a little ETH (the mint + approve + deposit are 3 L1 txs).
  `shared.token` mint is an open call, so any funded key works.
- The phone account's **L2 AztecAddress** (Profile → copy address).
- `.env` (never commit these; local smoke only):
  - `EXPO_PUBLIC_OXIDE_ENV=dev`
  - `EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE=true` (Release resolves dev.json)
  - `EXPO_PUBLIC_U9_SMOKE=true` (mounts the U9 panel)
  - `EXPO_PUBLIC_USE_SPONSOR_FPC=true` **or** completed App-Attest enrollment (fee method — see
    Notes)

## Step 0 — build the Release dev build

Build + install a **Release** build (native proving needs Release) with the `.env` above. Add
`EXPO_PUBLIC_OBSIDION_BENCHMARK_BUILD=true` + `EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH=true` only if
you also want the proving-latency number (Stage F).

## Step 1 — boot check (D6 identity gate)

- App boots to the wallet (no crash from the dev.json / HTTPS release guards).
- Console shows the resolved tuple. **Record `gitSha`** — it MUST equal the pinned `5ddc965`.
  If the boot-time drift WARN fires (`applied gitSha=… != pinned …`), STOP: the deployment
  rolled; re-pin `vendor/oxide` + the profile before trusting the run.

## Step 2 — fund on L1 (off-device)

Run from the repo root, filling the env:

```
L1_FUNDER_PRIVATE_KEY=0x… \
SEPOLIA_RPC_URL=https://… \
L2_NODE_URL=https://… \
PHONE_L2_ADDRESS=0x…64hex \
AMOUNT=5 \
pnpm --filter @obsidion/sdk u9:fund
```

It mints `shared.token`, deposits into the live `OxidePortal`, waits for L1→L2 propagation
(minutes), then prints a `U9 STORE PARAMS` JSON line. **Copy that line.**

## Step 3 — store on the phone

- In the floating **U9 smoke** panel, paste the JSON → tap **Store**. It runs
  `store_unclaimed_deposit` in the phone's PXE (a `.simulate()` — no gas). Expect `stored ✓`.
  - Panel error `recipient … != this account …` ⇒ you funded a different address; re-run Step 2
    with this phone's L2 address.
  - Panel error `deposit message does not exist` ⇒ propagation/sync not complete; wait and retry.
- Tap **Balance** → confirm `balance = <amount> (raw) > 0` (the pre-send gate).

## Step 4 — private send via FPC

- Do a normal in-app private send of part of the balance to any L2 contact/address.
- Confirm the tx proves on-device and lands on the live rollup (receipt / activity entry). The
  spend lazily consumes the unclaimed deposit.

## Step 5 — staging regression

- Rebuild (or a second build) with `EXPO_PUBLIC_OXIDE_ENV=staging` (drop the dev-manifest escape
  hatch) → confirm it boots against `staging.json` and passes the guards. No dev.json drift WARN
  should fire against staging.

## Verdict (fill in)

- Boot resolves live v4, `tuple.gitSha` = `__________` (== `5ddc965`? Y/N)
- Funding stored, pre-send balance = `__________` (> 0? Y/N)
- Private send landed on live v4: `__________` (tx / receipt)
- Staging still resolves + guards pass: Y/N
- Proving p50/p90 (if benchmark build): `__________`
- **U9 PASS / FAIL:** `__________`

## Notes / known gaps

- **Fee method on device:** without `EXPO_PUBLIC_USE_SPONSOR_FPC=true`, the send falls back to the
  App-Attest / ZK-sponsor path (enrollment + daily quota). The simplest smoke sets the flag.
- **Class-ID parity check at boot:** not implemented (a U2 deferral). Verify parity out-of-band
  (`pnpm build-contracts -c oxide_token_contract` vs the pin) before trusting a `methods.X is not a
  function` failure.
- The U9 panel + `u9:fund` are smoke-only tooling gated by `EXPO_PUBLIC_U9_SMOKE`; never ship the
  flag.
