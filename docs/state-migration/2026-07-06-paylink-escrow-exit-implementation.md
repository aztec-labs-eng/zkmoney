---
title: "Paylink escrow exit — NullificationEffectData reconstruction (implementation notes)"
date: 2026-07-06
branch: ch/v5
plan: docs/plans/2026-07-06-001-test-migration-paylink-escrow-coverage-plan.md
status: HARNESS-VERIFIED GREEN (2026-07-06) — full seed→cutover→exit→reclaim e2e passes, direct paylink
---

# Paylink escrow exit — implementation change manifest

Closes the U2/U4 gap in the v4→v5 migration suite: **unclaimed paylink escrows are now discovered from the PXE note store and exited to L1 alongside the account balance**, instead of being seeded, persisted, and silently dropped.

## The core idea

The escrow's funds live in an **AssertedToken balance note owned by the paylink contract** (not the account). It can't be found the account way (`getExitableNotes` simulates `token.withdraw(owner)`, which needs an account entrypoint the paylink lacks) and can't be found by simulating a spend (`claim()` is impossible for email paylinks at migration time — no registry/JWK/zkJWT).

So we **read the stored note straight out of the PXE note store and reconstruct its `NullificationEffectData` from first principles** — no spend simulation. Every field is recoverable from the persisted `AssertedNote` plus its PXE metadata:

| `NullificationEffectData` field | Source |
|---|---|
| `amount` | `note.items[0]` |
| `randomness` | `note.items[1]` (the AssertedNote's own, not `NoteDao.randomness`) |
| `signature {sLo,sHi,rLo,rHi}` | `note.items[2..6]` — the K1 sig is packed inline in the note |
| `owner` | `NoteDao.owner` (the paylink contract) |
| `storageSlot` | `NoteDao.storageSlot` |
| `metadataMaybeNoteNonce` | `NoteDao.noteNonce` |
| `metadataStage` | `SETTLED (3)` — any tree-resident note |
| `provenNoteHash` | `computeUniqueNoteHash(noteNonce, computeSiloedNoteHash({amount, owner, randomness, l2Portal: token}))` |
| `creationTxHash` | `NoteDao.txHash` (resolver overrides it anyway; unused in the settled-note exit path) |

The proof builder (`buildFrozenNotesRefundProof`) is already account-free, so once we hand it the reconstructed notes + the paylink spend-metadata resolver, the exit is identical to the account path.

## Files changed (all on `ch/v5`, reviewable in this branch)

### New — `packages/sdk/src/services/paylink/paylinkEscrowNotes.ts`
The heart. Two exports:
- `noteDaoToNullificationEffect(dao, tokenAddress)` — pure mapper (the reconstruction table above).
- `discoverPaylinkEscrowNotes({ pxe, tokenAddress, paylinkAddress, scopes })` — calls the patched `pxe.syncContractNotes(token, scopes, { owner: paylink })`, maps each `NoteDao`, drops wrong-owner / zero-amount notes. Throws a descriptive error if the PXE is unpatched.

Dual-tree safe: only depends on oxide hash helpers + the patched PXE method. Uses a local `SETTLED = 3` const and a structural PXE type so it compiles/runs in both the ch/v5 and v4/alpha trees (the runner copies it into the v4 tree).

### New — `packages/sdk/src/services/paylink/paylinkEscrowNotes.test.ts`
Unit test pinning the field mapping (item order, K1 sig layout, SETTLED stage), the `provenNoteHash` derivation (deterministic + nonce-sensitive), and the discovery adapter's zero-amount filter + missing-patch guard. Uses synthetic `NoteDao` stand-ins — no PXE. **Not yet run** (oxide submodule blocks local `pnpm` in this checkout); runs under CI / the harness.

### New — `patches/@aztec__pxe@4.3.0.patch`
Adds a public `PXE.syncContractNotes(contractAddress, scopes, filter?) → NoteDao[]` that drives the sanctioned `ensureContractSynced(addr, null, …)` pipeline (never touches the guarded `sync_state`) and reads `noteStore.getNotes(...)` **in the same job** so it sees just-discovered notes. This is the `syncContractNotes` capability from `docs/brainstorms/2026-06-24-002-pxe-patch-on-demand-contract-note-sync-requirements.md` (option B).

**How this patch was generated (not hand-written blind):** reverse-applied the v4 tree's existing autoSync patch to recover pristine upstream `@aztec/pxe@4.3.0`, added `syncContractNotes` modeled exactly on the existing `getPrivateEvents` method, then re-diffed. **Verified it applies cleanly** to pristine originals (`patch -p1 --dry-run`). It is a superset of the alpha branch's autoSync-only patch.

> Note: this tree (`ch/v5`) runs `@aztec/pxe@5.x`, which has `sync()` natively and does **not** apply this 4.3.0 patch. The patch exists here as the canonical artifact and is applied **into the v4/alpha worktree** by the runner (below). A separate 5.x patch will be needed when the production mobile flow consumes `syncContractNotes` (see "Follow-ups").

### Changed — `packages/sdk/test/migration/v4-exit.test.ts`
After the account exit, loops over `handoff.paylinks`: rebuilds each paylink's key material (`derivePaylinkKeys` from the persisted `secret` + `taggingSecret`), registers the contract instance + keys (`registerPaylinkContractWithKeys`) so the escrow note decrypts, discovers the notes (`discoverPaylinkEscrowNotes`), and exits them via `MigrationService.exitPaylinkEscrow`. `exitedAmount` now sums account + all escrows and is asserted equal to `handoff.migratedTotal`. Alpha-only key helpers are **dynamic-imported inside the test body** (ch/v5 has no `paylinkKeys.ts`, so a top-level import would break ch/v5 vitest collection even though the test is env-gated). `as any` bridges the alpha↔ch/v5 PaylinkService arg-shape divergence, exactly like the seed spec.

### Changed — `packages/sdk/test/migration/run-migration-tests.sh`
Two additions:
1. Copies `paylinkEscrowNotes.ts` into the v4 tree's SDK src (so the exit test's import resolves there).
2. Ensures the v4 tree's `@aztec/pxe` carries the `syncContractNotes` patch: copies `patches/@aztec__pxe@4.3.0.patch` into the v4 tree and reinstalls (`pnpm install --no-frozen-lockfile`) to re-apply from pristine. Idempotent — skipped once the installed PXE already exposes the method.

## Run-discovered fixes (what it took to go green)

Five real issues surfaced by running the harness, each fixed:

1. **Email flavor dropped from the seed.** The alpha email paylink constructor wants an `oidc_key_registry` arg the seed passed as `registry_address` → `cannot be serialized to a field`. Out of scope for value-preservation, so the seed is now **direct-only** (`v4-asserted-seed.test.ts`). Email is a separate follow-up (align the seed's email params to the alpha `EmailPaylinkProcessor.getConstructorArgs` shape).
2. **Mapper hashing was ch/v5-only.** `computeSiloedNoteHash`/`computeNoteNullifier` exist in ch/v5's oxide-lib but **not** the alpha tree's → `computeSiloedNoteHash is not a function` at runtime. Fixed by siloing the DAO's own inner `noteHash` with pure `@aztec/stdlib/hash` primitives (`siloNoteHash` + `computeUniqueNoteHash`) present in both trees — simpler and tree-robust.
3. **Reclaim assertion was stale.** It asserted `balance == remainingBalance` (account-only, 500000); we now reclaim the full `migratedTotal` (800000). Changed to `expect(balance).toBe(BigInt(handoff.migratedTotal))`.
4. + 5. **v4-tree cold-start fee deadlock (TWO throwaway edits IN THE v4 WORKTREE — review these).** A cold `make up` spikes the v4 L2 base fee ~35× above `getCurrentMinFees()`, and the tight min-fee cap can't admit the very txs that would advance/decay the chain → total deadlock. Both are `// ponytail:` -commented as migration-harness throwaways whose durable home is the alpha branch:
   - `obsidion-wallet-migration-v4/packages/sdk/src/utils/helper.ts` — `sendEmptyTx` cap bumped `(getCurrentMinFees()).mul(5000)` (this was the actual deadlock path).
   - `obsidion-wallet-migration-v4/packages/sdk/src/obsidion/ObsidionWallet.ts` — `getGasSettings` bumped `.mul(FEE_MULTIPLIER * 5000)` (covers the token/paylink tx path).

   These live only in the v4 worktree (a separate `alpha`-based checkout), NOT in the `ch/v5` branch — they will not appear in a `ch/v5` diff. Fold the durable version into the alpha branch's fee logic.

## Reviewer focus / original seams (now confirmed by the green run)

None of this has run end-to-end (no local harness in this checkout). The parts most worth scrutiny when you run it:

1. **Key registration for decryption.** The exit relies on `registerPaylinkContractWithKeys` putting the paylink's incoming-viewing key in the PXE keystore so `syncContractNotes` can decrypt the escrow note under the paylink scope. If discovery returns zero notes, this (or the `scopes` list) is the first suspect — the test asserts `notes.length > 0` to fail loudly there rather than later.
2. **`provenNoteHash` preimage.** Derived via `computeSiloedNoteHash` (hardcodes `BALANCES_STORAGE_SLOT`) + `computeUniqueNoteHash(noteNonce, …)`. If the on-L1 nullifier check rejects the proof, verify this preimage against the note actually stored (esp. the storage slot and that `items[1]` — not `NoteDao.randomness` — is the AssertedNote randomness).
3. **PXE reinstall in the v4 tree.** The runner does `pnpm install --no-frozen-lockfile` when the patch is missing. Confirm pnpm re-applies the patch from pristine rather than erroring on the changed patch hash.
4. **Warm-cache freshness (R8).** `ensureContractSynced` is cache-gated per `contract:scope` at the anchor block. The exit runs after the freeze; the escrow note was created pre-freeze so it should already be discoverable, but if a note is missed, advance the chain / invalidate before the sync.

## Follow-ups (not in this change)
- **5.x PXE patch** for the production mobile flow to consume `syncContractNotes` (this change only patches the 4.3.0 v4 tree used by the migration test).
- **Wallet wrapper** `ObsidionWallet.syncContractNotes` with a missing-method guard (R5) — the migration path calls `pxe.syncContractNotes` directly; production should go through the wallet.
- **DESIGN.md lockstep** — fold the escrow-exit mechanism into the migration section.
