# v4 → v5 alpha-account migration suite

Tests that an Obsidion alpha account created on Aztec **v4** (4.3.0, the `alpha` branch pin) — one that has **sent a few transactions** — migrates to **v5** (this tree's nightly pin): after the governance cutover the same secret + signing key re-establish a working account on the v5 rollup, and the demoted v4 chain still serves the account's history.

Built on the dual-rollup harness documented in [`docs/oxide-migration-harness-report.md`](../../../../docs/oxide-migration-harness-report.md) (`vendor/oxide/migration/harness`): one anvil L1, one registry, v4 rollup canonical on `:8080`, v5 rollup registered on `:8081`, one chain driver proving both.

## Run

```shell
cd packages/sdk
./test/migration/run-migration-tests.sh          # everything: harness up → seed v4 → cutover + v5 suite
./test/migration/run-migration-tests.sh --down   # tear the harness down
FORCE_SEED=1 ./test/migration/run-migration-tests.sh   # re-seed a fresh account on v4
```

Every step is idempotent — re-running skips the harness/worktree/seed work already done.

## Prerequisites (once per machine)

- Docker (linux/amd64), Foundry (`anvil`, `cast`), `jq`, `python3` on PATH
- Both Aztec toolchains: `aztec-up install 4.3.0` and `aztec-up install <v5 pin from packages/sdk/package.json>`
- `docker pull aztecprotocol/aztec:4.3.0` and the v5 image
- A checkout-able `alpha` branch (the v4-pinned worktree is created from it) and the `vendor/oxide` submodule reachable (first worktree install initializes it)

First run is slow: v4 worktree `pnpm install`, v4 Noir contract compile (~10–20 min), and 24s harness slots per tx. Subsequent runs reuse all of it.

## How it works

Two Aztec protocol versions can never share one `node_modules`, so the v4 phase runs as a **subprocess in a v4-pinned worktree** of this repo (default `../obsidion-wallet-migration-v4`, branch `alpha`, whose SDK test helpers are API-identical):

1. `v4-seed.test.ts` (copied into the worktree, run there against `:8080`): creates an alpha account, deploys + mints the wonderland test token, sends 3 private transfers, writes `state/handoff.json` (secret key, signing key, addresses, tx hashes, balance, block height).
2. `migration.test.ts` (this tree, against `:8081`), ordered steps in one file since harness state is global:
   - validates the handoff,
   - `make upgrade` (governance cutover) and asserts `getCanonicalRollup()` == v5,
   - asserts the demoted v4 chain retains the seeded height and serves success receipts for all seeded tx hashes (raw JSON-RPC — no v4 SDK in this process),
   - `createObsidionAccount` with the **same** secret + signing key on v5, funds it, transfers, asserts balance.

**Migration semantics: key continuity, not address continuity.** The v5-compiled account artifact is a different contract class, so the same secret derives a different address on v5 — asserted explicitly. What the user carries across the migration is their keys.

Both test files are env-gated (`MIGRATION_SEED` / `MIGRATION_HANDOFF`) and skip in normal `pnpm test` runs. `state/` is gitignored.

## Phase 2 (exit-and-reclaim) — design

Phase 1 proves key continuity. The *funds* migration per the oxide design is exit-and-reclaim: AssertedToken notes on v4 are refunded out of the frozen v4 portal to L1 (`frozen notes refund`: Noir proof + TEE co-signature verified on L1), then re-deposited and claimed on v5. All of it runs locally with no enclave — oxide's own e2e (`vendor/oxide/yarn-project/end-to-end/src/e2e_frozen_notes_refund.test.ts`) uses `LocalTeeSigner` + in-process WASM UltraHonk proving against the committed L1 verifier.

Planned flow, extending the same wrapper:

1. **v4 seed (v4 tree):** deploy the local TEE portal stack against node-v4 (`assertedTokenOxideSandbox.ts` exists on alpha; harness anvil mirrors the sandbox defaults it hardcodes), fund the alpha account with AssertedToken via deposit→claim, send a few transfers. Persist to the handoff: TEE signer secret key, portal + ERC20 addresses (`LocalTeeSigner` must be reconstructable for the refund co-sig).
2. **Cutover** (`make upgrade`) — as phase 1.
3. **v4 exit (v4 tree subprocess):** `portal.freeze()` (as owner; permissionless path also opens once v4 is non-canonical) → enumerate refundable notes → build the frozen-notes refund proof with the reconstructed `LocalTeeSigner` → submit to L1 → assert the ERC20 landed at the L1 recipient. NOTE: on the alpha-pinned oxide commit (`ade5dbd`) the client API uses the older *escape door* names: `getFrozenNotesEscapeDoorCandidates`, `buildFrozenNotesEscapeDoorProof`, `l1_operations.withdrawFrozenNotes`, `signFrozenNotesEscapeDoorFinalization` (`@oxide/escape-door-proof`).
4. **v5 reclaim (this tree):** deploy the v5 portal stack against node-v5 bound to the *same* L1 ERC20, deposit the recovered funds for the re-established account, claim, assert the private balance survived the migration.

One-time prep the wrapper must add for phase 2: build the escape-door/refund circuit artifact in the v4 tree's vendored oxide (`noir-projects/bootstrap.sh` under the 4.3.0 toolchain — the artifact JSON is gitignored). L1 txs for the exit leg must come from a dedicated anvil EOA (not acct0 — it's the sequencers' publisher and its nonce space races; see report §8).
