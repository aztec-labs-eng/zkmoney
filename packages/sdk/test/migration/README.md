# v4 → v5 alpha-account migration suite

Tests that an Obsidion alpha account created on Aztec **v4** (4.3.0, the `alpha` branch pin) — one that has **sent a few transactions** — migrates to **v5** (this tree's Aztec pin): after the governance cutover the same secret + signing key re-establish a working account on the v5 rollup, and the demoted v4 chain still serves the account's history.

Built on the dual-rollup harness at [`harness/`](./harness) (v4 = 4.3.0, v5 = this tree's Aztec pin, currently 5.0.1): one anvil L1, one registry, v4 rollup canonical on `:8080`, v5 rollup registered on `:8081`, one chain driver proving both. Override with `HARNESS_DIR` if needed.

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

Two Aztec protocol versions can never share one `node_modules`, so the v4 phases run as **subprocesses in a v4-pinned worktree** of this repo (default `../obsidion-wallet-migration-v4`, branch `alpha`, whose SDK test helpers are API-identical). **OxideToken — the constrained-delivery token — is the suite's only substrate**; every v4 transaction is the real portal-backed thing.

1. `v4-asserted-seed.test.ts` (copied into the worktree, run there against `:8080`): deploys the local TEE portal stack (LocalTeeSigner, no enclave), funds a fresh alpha account via a real L1 deposit → L2 claim, sends asserted transfers, writes `state/asserted-handoff.json` (secrets, TEE key, portal/ERC20/token addresses, tx hashes, balance, PXE dir).
2. `migration.sandbox.test.ts` (this tree, against `:8081`): validates the handoff, `make upgrade` + asserts `getCanonicalRollup()` == v5, asserts the demoted v4 chain retains the seeded height and serves finalized receipts for the asserted transfers (raw JSON-RPC — no v4 SDK in this process), and asserts the same keys derive a (different-address) account on v5.
3. `v4-exit.test.ts` + `reclaim.sandbox.test.ts` migrate the funds themselves (see Phase 2 below); the reclaim is also what proves the re-established account transacts on v5.

**Migration semantics: key continuity, not address continuity.** The v5-compiled account artifact is a different contract class, so the same secret derives a different address on v5 — asserted explicitly. What the user carries across the migration is their keys.

The migration files are outside the canonical `pnpm test` unit suite and run only through `run-migration-tests.sh`; their individual phases are additionally env-gated (`MIGRATION_SEED` / `MIGRATION_HANDOFF`). `state/` is gitignored.

## Phase 2 (exit-and-reclaim) — design

Phase 1 proves key continuity. The *funds* migration per the oxide design is exit-and-reclaim: OxideToken notes on v4 are refunded out of the frozen v4 portal to L1 (`frozen notes refund`: Noir proof + TEE co-signature verified on L1), then re-deposited and claimed on v5. All of it runs locally with no enclave — oxide's own e2e (`vendor/oxide/yarn-project/end-to-end/src/e2e_frozen_notes_refund.test.ts`) uses `LocalTeeSigner` + in-process WASM UltraHonk proving against the committed L1 verifier.

The user-perspective steps (freeze, exit-note enumeration, exit-proof + L1 withdrawal, deposit + claim) live in `packages/sdk/src/services/MigrationService.ts`. It is typed against this tree's oxide and feature-detects the alpha-pinned escape-door API at runtime, so the wrapper copies it into the v4 worktree's `src/services/` alongside the test copies; the specs below are thin wiring around it.

Flow, extending the same wrapper:

1. **v4 seed (v4 tree):** deploy the local TEE portal stack against node-v4 (`assertedTokenOxideSandbox.ts` — alpha's spelling of this tree's `oxideTokenSandbox.ts` — exists there; harness anvil mirrors the sandbox defaults it hardcodes), fund the alpha account with OxideToken via deposit→claim, send a few transfers. Persist to the handoff: TEE signer secret key, portal + ERC20 addresses (`LocalTeeSigner` must be reconstructable for the refund co-sig).
2. **Cutover** (`make upgrade`) — as phase 1.
3. **v4 exit (v4 tree subprocess):** `portal.freeze()` (as owner; permissionless path also opens once v4 is non-canonical) → enumerate refundable notes → build the frozen-notes refund proof with the reconstructed `LocalTeeSigner` → **encode it as an L1 operation** (`MigrationService.emitExitL1Operation`) and write it to the handoff. Nothing from the note legs reaches L1 in this phase (the spec asserts the recipient's balance is unchanged across them) — the app has no L1 signer, so a harness that submitted directly would prove a path that no longer ships. The deposit-refund flavors below DO call the portal directly, so the phase's own L1 delta is exactly their total. The same spec then exits the seed's **swept-but-never-claimed deposit** via the frozen-deposit refund (`MigrationService.exitFrozenDeposit`: message membership + claim-nullifier non-inclusion at the freeze archive, `tsk_m` second factor, TEE co-sig — both oxide pins ship the same refund-era deposit API, no feature detection) and asserts the claimed funding deposit CANNOT be refunded (typed `DepositExitError` reason `already-claimed`, non-inclusion witness on the cause, no L1 call). The seed creates that deposit via a direct `portal.deposit` (same message shape as a relayer sweep) and waits for **proven absorption** — a membership witness at the proven tip — before the handoff; "message ready" alone is consumability, not proven inclusion. The suite's acceptance frame is the full **residual-category matrix** oxide's testnet orchestrator enumerates: unspent notes, unclaimed paylink escrow, swept-never-claimed ("carol"), claim-erased ("dave"), and unprocessed absorption ("erin"). Dave and erin are staged behind the harness's **prove-ceiling** (`harness/README.md`): the seed pins v4's proven tip via a state file the driver re-reads every tick, dave's deposit is proven first and only his claim+spend land in the (erased-at-freeze) unproven window, and erin's inbox subtree is closed via the `advanceInboxInProgress` cheat with her absorption unproven. Dave's deposit is seeded through a **genuine SIPA sweep** (fee store + subsidy manager + Registry-deployed SIPA clone swept into the Pool), so his `Sweep(index, netAmount)` log is real; the exit enumerates him through the PRODUCTION surface — `createDepositExitL1Reads` (sdk `readSweepEvents`/`readDepositMessageKey`) feeding `enumerateDepositExitCandidates` in migration mode — asserts the candidate carries the Sweep log's NET amount (not the record's display amount), and refunds via `exitFrozenDeposit` under his own persisted identity, co-signed through `RemoteTeeSigner.connect` against an in-process mock enclave (real `EnclaveSession` + framed RPC server behind an HTTP↔TCP shim; the seed registers a derived HPKE key on the TEE binding so the sealed round-trip opens). Erin exits via `exitDepositWithFallback` (frozen attempt → strict membership-witness failure → `exitUnprocessedDeposit` with a real inbox sibling path built by `inboxSiblingPath.ts`). Accounting is per-identity: `migratedTotal` stays the alpha account's own equality; dave/erin assert their own amounts; the reclaim recovers the grand total. Dave's refund is his FULL escrow — his erased consuming transfer nets nothing out. **Prune tolerance:** if node-v4 prunes the held pending chain, dave stays unclaimed-at-proven and erin unabsorbed-at-proven — no assertion may depend on held-window state at `latest` after the cutover. NOTE: on the alpha-pinned oxide commit (`ade5dbd`) the client API uses the older *escape door* names: `getFrozenNotesEscapeDoorCandidates`, `buildFrozenNotesEscapeDoorProof`, `l1_operations.withdrawFrozenNotes`, `signFrozenNotesEscapeDoorFinalization` (`@oxide/escape-door-proof`).

3b. **broadcast + execution (v5 tree):** `broadcastExit.sandbox.test.ts` reads the operations back out of the handoff, publishes them on the canonical rollup through the `SIPABroadcaster`, then waits for a relayer to execute them and asserts the ERC20 arrives at the bound recipient. The proof is built in the v4-pinned subprocess while the broadcast is a v5 transaction, so the payload crosses the tree boundary through the handoff file — the same emit → broadcast split oxide's own migration runner uses. This proves the *channel*; the app's own `broadcastExitOperation.ts` is React Native code Node cannot import, and is covered by its unit tests plus the device smoke.

   The runner starts the relayer with `OXIDE_RELAYER_MODES=deposits,l1-operations` for this phase (the mode is off by default). Locally `--allow-unprofitable` is `true`, which pins `minPayout` to zero, so an unfunded SubsidyManager still executes — a deliberate divergence from staging, whose relayer runs the CLI default `false` and therefore skips a zero-payout operation. Keep it visible rather than papering over it: a profitability gap that bites on staging must not be invisible here. Set `MIGRATION_SKIP_BROADCAST=1` for the negative case — the broadcast succeeds, nothing executes, and a record rests in `awaitingExecution` rather than reporting done.

   Both addresses come from `state/addresses.json` and fail loudly when absent; override with `MIGRATION_EXIT_SUBSIDY_MANAGER` and `MIGRATION_SIPA_BROADCASTER`. The exit-flow SubsidyManager is a required `Pool.processWithdrawals` argument that the Pool rejects at zero and binds to the portal, so it is needed even where the payout itself is moot.

   The version split is absorbed inside `MigrationService`: it imports `@oxide/oxide-client/frozen_notes.js` as a namespace (present on both pins) and picks the refund-era or escape-door-era functions at runtime, so neither the service nor the exit test shows unresolved imports in either tree.
4. **v5 reclaim (this tree):** deploy the v5 portal stack against node-v5 bound to the *same* L1 ERC20, deposit the recovered funds for the re-established account, claim, assert the private balance survived the migration.

One-time prep the wrapper must add for phase 2: build the escape-door/refund circuit artifact in the v4 tree's vendored oxide (`noir-projects/bootstrap.sh` under the 4.3.0 toolchain — the artifact JSON is gitignored). L1 txs for the exit leg must come from a dedicated anvil EOA (not acct0 — it's the sequencers' publisher and its nonce space races; see report §8).

**Recovery rule:** if the reclaim leg fails *between* its L1 deposit and the L2 claim, the recovered ERC20 is stranded in that attempt's (now-orphaned) v5 portal — each attempt deploys a fresh portal, so the deposit is not resumable. Re-run with `FORCE_SEED=1` to regenerate the whole phase-2 pipeline from a fresh account.

**Note on the rebased oxide claim API:** the 2026-07-03 vendored-oxide rebase removed `submit({ kind: "claim" })`; the current flow is `l1Ops.deposit` → `store_deposit(...).simulate()` (balance materializes; the on-chain claim is consumed lazily by the next spend). `MigrationService.reclaimDeposit` implements it; `test/utils/oxideTokenSandbox.ts` (and the handshake bring-up that uses it) still call the removed API and need the same migration.
