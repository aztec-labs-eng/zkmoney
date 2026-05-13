# Aztec Version Bump: v4.1.0-rc.4 → v4.3.0-nightly.20260421

Working notes and status for the in-progress upgrade. Excludes mobile and pxe workspaces — those are handled in follow-up bumps.

## TL;DR

All active contracts compile with the new toolchain (17 of 17, including `email_registry`, `paylink_email`, and the `zkJWT` circuit). `account_modules/` and `account/` stay excluded as legacy contracts that the alpha branch deprecated.
All TypeScript packages (`contracts`, `sdk`, `front-core`, `backend`, plus their transitive `l1-bridge`) build cleanly.
`email_registry` / `paylink_email` / `zkJWT` were unblocked by consolidating the breaking Noir lib deps under `libs/vendor-noir-libs/` — that vendor chain has since been **fully retired** as upstream tags caught up (final lib: `noir_base64 v0.5.0` shipped 2026-05-11). See the [Vendored libs](#vendored-libs--libsvendor-noir-libs-retired) section for the historical rationale.

| Target | Status |
|---|---|
| `pnpm build-contracts` | ✓ green |
| `packages/contracts` TS build | ✓ green |
| `packages/pxe` TS build | ✓ green (fork re-synced with upstream v4.3.0-nightly) |
| `packages/sdk` TS build | ✓ green |
| `packages/front-core` TS build | ✓ green |
| `packages/backend` TS build | ✓ green |

### Test results (CI workflow subset)

| Suite | Result |
|---|---|
| `backend/paylinkStorage` | 78/78 ✓ |
| `backend/sender-discovery` | 23/23 ✓ |
| `backend/email-registry` (service) | 35/35 ✓ |
| `l1-bridge` Solidity + TS | 63/63 ✓ |
| `front-core` | 198/198 ✓ |
| `backend/ens-gateway` | 281/281 ✓ (Anvil-gated CCIP/stealth blocks unskipped 2026-04-22 — test helper was missing `refundBasePublicKey` in its `/register-tag` body; CI now also exports `ANVIL=true` so the gated blocks actually run) |
| `backend/bridge-relayer` | 131/131 ✓ |
| `sdk/paylinkService` (unit) | 39/39 ✓ |
| `sdk/token` | 16/16 ✓ |
| `sdk/alpha_account` | 16/16 ✓ (PaylinkEmail-deposit integration unskipped 2026-04-22 — the vendor-noir-libs unblock already covered it) |
| `sdk/paylink/direct` | 3/3 ✓ |
| `sdk/paylink/zkpName` | 9/13 (4 failing on zkPassport claim flow — stale fixtures, see blocker §3) |
| `sdk/identityRegistry` | 5/12 (7 failing — stale zkPassport fixtures, see blocker §3) |
| `sdk/email/emailRegistry` | 15/15 ✓ (unblocked by `vendor-noir-libs/` + chain-time iat helper) |
| `sdk/email/emailRegistryObsidionAccount` | 5/5 ✓ (same unblock) |
| `sdk/paylink/email` | 9/14 (5 failing on ZK-claim happy path — stale zkJWT fixture, see blocker §6) |
| `backend/fees` | 92/94 ✓ + 2 skipped (2026-04-22: removed committed `.js`/`.d.ts` twins in `test/` that were making vitest double-run every suite; baked `USE_LOCAL_ARTIFACT=true` into `test` script since remote `registry.obsidion.xyz/download-artifacts` returns nginx 502 and every `fetchArtifact`-by-hash fed HTML into `JSON.parse`; cleaned reach-into-src relative imports in `FeeJuiceBridgeHandler.ts` + two test files that were breaking suite load under vitest's resolver. 2026-04-23: fixed `ObsidionWallet.create` / `ObsidionWalletBackend.create` silently ignoring caller-provided `dataDirectory` (they were unconditionally overwriting with `pxe-${rollupAddress}` after the spread); added `dataDirectory` option to `FPCManager.create` and had `FeeWalletInit.test.ts` pass `pxe-test-FeeWalletInit-${Date.now()}` so each test file gets its own PXE LMDB env — cleared the last `mdb_txn_begin: 22 - Invalid argument` on the full-funding-flow test (root cause: multiple test files writing to the same LMDB dir inside one Node process). Also unskipped `quotefpc.test.ts > creates another pxe and queries the balance of the usdc token` — the stale comment claimed a single-note discovery limitation, but it passes cleanly on v4.3.0. Remaining 2 skips are real: `fee_juice_bridging.test.ts > should verify FPC can pay for transactions` and `fpc_service.test.ts > should make USDC transfer with private fee payment using USDC FPC` — both call `fpc_contract` (which imports `Token` from `wonderland_token`) against an ObsidionToken address; `transfer_private_to_public` only exists on wonderland_token, so PXE can't resolve selector `0xaf28c76f`. Unblock requires either porting `fpc_contract` to the Obsidion token interface or deploying a Wonderland-compatible token in those two tests. Not production-relevant — Obsidion ships `sponsor_fpc` and `obsidion_fpc`, never `fpc_contract` — so leaving skipped. Sequencer allowlist (`TX_PUBLIC_SETUP_ALLOWLIST` env var on the Aztec node / sandbox) would still be needed for any custom-class FPC's public teardown to run, but that's downstream of the selector mismatch. Comments on the skips updated to reflect the real reason.) |

Remaining work is a few sandbox-level runtime failures around FPC + zkPassport claim + identityRegistry, the zkJWT fixture regen for paylink/email claim path (blocker §6, separate owner), plus the mobile workspace (deferred).

## Root cause of the initial failure

Running `pnpm bump` appeared to succeed but the next `pnpm build-contracts` blew up with 1500+ "cannot find `self` in this scope" errors in `wonderland_token`. Misleading, because the contract sources were already on the v4.2.0+ syntax (`#[external("public")]`, `#[view]`, etc.). The real problem:

- `scripts/update_versions.sh` globbed `find packages/sdk -name 'Nargo.toml'` — but no Nargo.toml files live under `packages/sdk/`. They're all under `packages/contracts/contracts/**`. The script silently updated zero Nargo.toml files.
- So after "bumping" we had an `aztec` CLI / nargo compiler at v4.3.0-nightly compiling against `aztec-nr` source still pinned at `tag = "v4.1.0-rc.4"` in every contract's Nargo.toml. Macro expansion went sideways and cascaded into thousands of noise errors.

## Changes landed

### Tooling

- **`scripts/update_versions.sh`** — point Nargo.toml glob at `packages/contracts/` instead of `packages/sdk/`. Skip `packages/mobile/**` and `packages/pxe/**` in the package.json pass so we don't clobber either workspace.
- **`scripts/build_contracts.sh`** — exclusion patterns now match path components (slash-bounded), so `-e account` no longer accidentally excludes `alpha_account` / `account_modules`. Matching was previously a bare substring check.
- **root `package.json`** — `update-versions` npm script rewritten so `--oldVersion` reflects the just-bumped version; ready for the next bump.
- **`packages/backend/ens-gateway/package.json`** — two deps were pinned as bare `"4.1.0-rc.4"` (no `v` prefix) and the script's `"$OLD_VERSION"` regex missed them; fixed manually.

### Version bumps

- **33 `Nargo.toml` files** — `tag = "v4.1.0-rc.4"` → `tag = "v4.3.0-nightly.20260421"` for `aztec`, `uint_note`, `balance_set`, `compressed_string`, `address_note`, `field_note`, `contract_instance_registry`, `public_checks`, etc. (All via the fixed update script.)
- **`noir-lang/poseidon`** — bumped `v0.1.1` → `v0.3.0` in 8 Nargo.toml files (`libs/jwt`, `libs/paylink_note`, `libs/att_verifier_lib`, `fee_paying/obsidion_fpc`, `paylink/paylink_direct`, `paylink/paylink_email`, `paylink/paylink_twitter`, `paylink/paylink_zkp_name`). v0.1.1 used a `RATE` comptime global that the new nargo rejects in runtime contexts.
- **`noir-lang/schnorr`** — bumped `v0.1.3` → `v0.2.0` in `libs/fpc/Nargo.toml`. v0.1.3 accesses `EmbeddedCurvePoint.is_infinite` as a struct field, which Noir dropped; v0.2.0 uses the `.is_infinite()` method instead.

### Vendored libs — `libs/vendor-noir-libs/` (RETIRED)

> **Status (2026-05-12):** All vendored libs are retired and the directory is deleted. `noir-lang/noir_base64 v0.5.0` (released 2026-05-11) ships the `u1 → u8` generic-bound fix that prompted the last vendor; consumers (`libs/jwt`, `alpha/alpha_account`) repoint at `{ tag = "v0.5.0", git = "..." }`. Section preserved below as historical record of why the vendor chain existed and what each patch was for.

All external Noir libs that don't have a clean upstream tag for current Noir were consolidated under `packages/contracts/contracts/libs/vendor-noir-libs/`. Per-lib rationale below:

| Dir | Upstream source | Patch |
|---|---|---|
| `noir_base64/` | `noir-lang/noir_base64` at commit `a721075...` (post-v0.4.2, unreleased) | `u1` → `u8` on `UseUrlTable` / `UseURLTable` / `Pad` / `HasPadding` generics. |
| `noir_bignum/` | `noir-lang/noir-bignum v0.9.2` | Nargo.toml `poseidon` dep bumped `v0.2.6` → `v0.3.0` (old pin used the removed 2-arg `poseidon2_permutation`). |
| `noir_rsa/` | `zkpassport/noir_rsa v0.10.0` (cached commit `42664c4`; no remote tag) | Nargo.toml `sha512` + `bignum` deps repointed to sibling vendor paths — v0.10.0 pinned `sha512 v0.1.1` (`u1` issue) and `bignum v0.9.2` (stale `poseidon`). |
| `sha512/` | `zkpassport/sha512 v0.2.0` | None — v0.2.0 is clean upstream. Vendored only so `noir_rsa` has a local path to point at. |

Also `nodash` was bumped **in place** (not vendored) from `v0.42.0` → `v0.45.0` in `libs/jwt/Nargo.toml` — v0.42.0 used the removed `FunctionDefinition::set_body` comptime reflection API, and v0.45.0 drops that plus bumps its own `poseidon` dep to `v0.3.0`.

**Why a vendor and not `rev = ...`:** confirmed empirically that when a Nargo.toml git dep specifies both `tag` and `rev`, nargo fetches the tag's commit and silently ignores `rev`. Verified by clearing the cache, pinning `tag = "v0.4.2", rev = "a721075..."`, running compile, then checking `~/nargo/github.com/noir-lang/noir_base64/v0.4.2`'s HEAD — it was `d5e0f35` (the v0.4.2 tag commit), not `a721075`. So for a commit that isn't tagged upstream, the options are vendor (chosen) or fork-and-self-tag.

**Consumers that now use `vendor-noir-libs/`:**

- `libs/jwt/Nargo.toml` — `rsa`, `bignum`, `base64` via local paths (was all-git).
- `alpha/alpha_account/Nargo.toml` — `base64` (path updated from the old `noir_base64_vendor/` location).
- `account_modules/auth/webauthn/Nargo.toml` — `base64` (switched from git to vendor path).

Anything that imports these transitively (e.g. `email_registry`, `paylink_email`) inherits the vendored versions.

#### Cleanup path — how to retire these vendors later

When upstream publishes fixes that obviate each workaround, drop the vendor dir and repoint consumers back at the git tag. Signals to watch for, per lib:

- **`noir_base64`** — **RETIRED 2026-05-12.** `v0.5.0` (released 2026-05-11, commit `4200d5ffb1d4416f336c392ed7f3f729facbc2ad`) ships the `u1 → u8` fix and has no transitive deps. Consumers (`libs/jwt`, `alpha/alpha_account`) now use `{ tag = "v0.5.0", git = "https://github.com/noir-lang/noir_base64" }`. Vendor dir deleted.
- **`noir_bignum`** — watch for any `noir-lang/noir-bignum` tag after `v0.9.2` that bumps its internal `poseidon` to `v0.3.0+`. Inspect with `git show vX.Y.Z:Nargo.toml` on the remote. When present: drop `vendor-noir-libs/noir_bignum/`, repoint `vendor-noir-libs/noir_rsa/Nargo.toml`'s `bignum` dep back to the git tag (or if `noir_rsa` is also retired, the whole chain dissolves).
- **`noir_rsa`** — watch `zkpassport/noir_rsa` remote for a real `v0.10.0+` tag whose Nargo.toml pins `sha512 v0.2.0+` and `bignum v0.9.2+` (a tag that compiles against current Noir). When present: drop `vendor-noir-libs/noir_rsa/` and `vendor-noir-libs/sha512/`, repoint `libs/jwt/Nargo.toml`'s `rsa` dep back to `{ tag = "...", git = "..." }`.
- **`nodash`** — nothing to retire; this one is already back on an upstream tag (`v0.45.0`). If a future Noir bump breaks it again, bump the tag in `libs/jwt/Nargo.toml` directly.

Each retirement is a ~3-file edit. Order doesn't matter — they're independent except that retiring `noir_rsa` obsoletes `sha512` (the only `sha512` consumer is the vendored `noir_rsa`).

### Contract source migrations (v4.2→v4.3 aztec-nr API drift)

- **`wonderland_token/src/main.nr`** — three `uint_note` API adjustments:
  - `UintNote::partial(to, storage_slot, ctx, to, completer)` → `UintNote::partial(to, ctx, to, completer)` — the `storage_slot` argument was removed from `partial()` (it's now only supplied at completion time).
  - `partial.complete(ctx, completer, amount)` → `partial.complete(ctx, completer, storage_slot, amount)`.
  - `partial.complete_from_private(ctx, completer, amount)` → `partial.complete_from_private(ctx, completer, storage_slot, amount)`.

- **`fee_paying/obsidion_fpc/src/main.nr`** — three `EmbeddedCurvePoint { x, y, is_infinite: false }` constructors had `is_infinite` stripped. Noir dropped the field from `EmbeddedCurvePoint` (and `Point` now wraps `EmbeddedCurvePoint` separately, see aztec-packages `noir-protocol-circuits/crates/types/src/point.nr`).

- **`alpha/lib/src/utils.nr`**:
  - `capsules::load(this_address, CAPSULE_SLOT)` → `capsules::load(this_address, CAPSULE_SLOT, this_address)` — the third `scope: AztecAddress` arg is now required on `aztec::oracle::capsules::load`.
  - `OvpkM { inner: ovpk_m_point }` → `OvpkM { inner: ovpk_m_point.into() }` — the `inner` field is now `Point` (not `EmbeddedCurvePoint`); same fix for `TpkM`. `impl From<EmbeddedCurvePoint> for Point` exists upstream so `.into()` works.

- **`alpha/alpha_account/src/main.nr` + `alpha/alpha_account_test/src/main.nr`** — `mark_as_initialized_private` is now `pub(crate)` and not exported. Replaced all imports and 4 call sites with `mark_as_initialized_from_private_initializer(self.context, false)` — the second arg says "don't auto-enqueue a public-nullifier emission", which is correct here because neither contract has public-external functions that perform init checks.

- **`deposit/Nargo.toml` + `deposit/src/main.nr`** — removed unused `poseidon` + `field_note` deps. Both were only referenced inside commented-out code, and poseidon v0.1.1 was dragging in macros that no longer compile.

- **`paylink_zkp_name/src/utils.nr:30`** — `let index_bits: [u1; N] = index.to_le_bits()` → `let index_bits: [bool; N] = index.to_le_bits()` + dropped the `== 1` coercion in the loop body. `u1` was removed from Noir.

### Offchain message migration (`process_message` shim → `offchain_receive`)

In v4.1.0-rc.4 the `#[aztec]` macro auto-injected a `process_message(ciphertext, context)` external utility on every contract. v4.3.0 dropped that auto-injection in favor of a two-step `offchain_receive` (writes to the contract's offchain inbox) + `sync_state` (PXE-only, processes the inbox into notes) flow. We initially manually ported the v4.1 `process_message` body onto the three paylink contracts as a back-compat shim. **The shim has now been removed and the TS side migrated to the upstream `offchain_receive` pattern.** Concrete changes:

- **`packages/contracts/contracts/paylink/{paylink_direct,paylink_email,paylink_zkp_name}/src/main.nr`** — deleted the manual `process_message` utility + its imports (`CustomMessageHandler`, `process_message_ciphertext`, `MESSAGE_CIPHERTEXT_LEN`, `MessageContext`, `validate_and_store_enqueued_notes_and_events`). The macro-generated `offchain_receive` + `sync_state` (already present, automatic) provide the new entry points.

- **`packages/sdk/src/services/PaylinkService.ts::consumeNote`** — rewritten. Old: `escrowContract.methods.process_message(ciphertext, MessageContext{...}).simulate({from: escrow})`. New: queries the deposit tx's block header for its `globalVariables.timestamp` (the OffchainMessage's `anchor_block_timestamp`), then calls `escrowContract.methods.offchain_receive([{ ciphertext, recipient: escrow.address, tx_hash: txHash.hash, anchor_block_timestamp }]).simulate({from: escrow})`. PXE's auto-sync picks up the inbox entry on the next contract interaction. Removed the `MessageContext` import from `@aztec/stdlib/logs`.

- Pattern matches the upstream e2e flow at `aztec-packages/yarn-project/end-to-end/src/e2e_offchain_effect.test.ts:101-113` (offchain_receive + recipient + tx_hash + anchor_block_timestamp shape).

- Sender side untouched in this pass — `proveAndExtractCiphertext` still extracts ciphertext from `provenTx.offchainEffects[0].data.slice(2, PRIVATE_LOG_CIPHERTEXT_LEN)` (the `OFFCHAIN_MESSAGE_IDENTIFIER` + recipient prefix). Could be further simplified to use `interaction.send().offchainMessages` directly (v4.3 wallet `sendTx` returns the full `{receipt, offchainMessages}` shape per `aztec.js/src/wallet/wallet.ts:574-582`), but that's a deeper refactor of the deposit flow and was deferred.

Validation: `sdk/paylink/direct` 3/3 ✓ on the new path. `sdk/paylink/email` refund + non-claim tests pass; the 5 ZK-claim happy-path failures are unchanged from before — same stale-zkJWT-fixture root cause documented in blocker §6.

### Test infrastructure (sandbox clock drift + JWT fixtures)

- **`packages/sdk/test/utils/email.ts::getChainTimestamp(node)`** — new helper that reads `node.getBlockHeader('latest').globalVariables.timestamp` (returns `number`). The Aztec sandbox's slot-based block timestamps advance faster than wall-clock (measured ~5× on this rig); when the chain clock drifts past `iat + ALLOWED_DELAY` (10000s in `email_registry`), any JWT signed with `iat = Date.now()/1000` fails the contract's `iat < timestamp && timestamp <= iat + ALLOWED_DELAY` assertion. Helper replaces `Date.now()` at the test fixture layer.

- **`packages/sdk/test/utils/appleJwtGenerator.ts::generateAppleSignInFixture(email, nonce, iat?)`** — accepts an optional `iat`; falls back to wall-clock for back-compat with any non-test caller.

- **Consumers updated**: `emailRegistry.test.ts` + `emailRegistryObsidionAccount.test.ts` anchor `createJwtPayload({ iat: chainNow - 60 })`; the stale-iat negative test uses `chainNow - 1000000` instead of `Date.now() - 1000000`. All three `paylink/email/*.test.ts` files replaced `Math.floor(Date.now() / 1000)` in `until_claimable` / `from_claimable` computations with `(await getChainTimestamp(node))`. `malformedJwtGenerator.ts` left alone — no test suite imports it, only the offline `scripts/jwt/generate-malformed-jwt-fixtures.mjs`.

## Current state

### Compiling cleanly

17 contracts (`pnpm build-contracts -e account_modules account`):

- `wonderland_token`
- `obsidion_token`
- `deposit`
- `token_bridge`
- `email_registry`
- `paylink_direct`
- `paylink_email`
- `paylink_twitter`
- `paylink_zkp_name`
- `identity_registry`
- `alpha_account`
- `alpha_account_test`
- `fpc_contract`
- `obsidion_fpc`
- `sponsor_fpc`
- `account_modules/interface` (when not excluded — trivial)

Plus the `zkJWT` circuit (`packages/contracts/circuits/zkJWT`), consumed by `wallet-mobile`'s offline zkJWT proving.

### Excluded by design

- `packages/contracts/contracts/account_modules/` — the module-based account system was replaced by `alpha/alpha_account` in the current alpha branch.
- `packages/contracts/contracts/account/` — legacy account contract, same replacement.

The `-e` flags in the build command encode these exclusions. They are not broken; they are intentionally dropped.

## Blockers for clean (unrestricted) compile

### 1. `email_registry` + `paylink/paylink_email` — resolved

Resolved by consolidating the breaking Noir dep chain under `libs/vendor-noir-libs/`. See the [Vendored libs](#vendored-libs--libsvendor-noir-libs) section for the vendored lib list, patches applied, and the per-lib cleanup path for when upstream ships fixes.

The breakage was five independent upstream libraries all stuck on pre-Noir-current-semantics (either the `u1`-generic rejection, the `poseidon2_permutation` 2-arg-removal, or the `FunctionDefinition::set_body` comptime-API removal). Vendoring `noir_base64`, `noir_bignum`, `noir_rsa`, `sha512` and bumping `nodash v0.42.0 → v0.45.0` kills all 27 errors and gets `email_registry`, `paylink_email`, and the `zkJWT` circuit compiling.

Historical error groups observed when compiling `email_registry` (kept for reference in case a future bump regresses):

| Error | Source lib | Why |
|---|---|---|
| `` `u1` has been removed, use `bool` instead `` + numeric-generic type errors | `noir_base64 v0.4.2`, `zkpassport/sha512 v0.1.1` | Noir dropped `u1`. Fixed with `u8` in both vendors. |
| `Function expects 1 parameter but 2 were given` | `noir-lang/poseidon v0.2.6` / `v0.1.1` (pulled transitively by `noir-bignum` and `nodash`) | `poseidon2_permutation` dropped its second arg. Fixed by pointing `noir_bignum` / `nodash` at `poseidon v0.3.0`. |
| `` Comptime global `RATE` used in non-comptime code `` | `poseidon v0.1.1` (via stale `nodash v0.42.0`) | Same poseidon-version fix. |
| `No method named 'set_body' found for type 'FunctionDefinition'` | `olehmisar/nodash v0.42.0` | Noir removed the comptime reflection method. Fixed by bumping nodash to `v0.45.0`. |

### 2. `process_message` macro removal — resolved (migrated to `offchain_receive`)

In v4.1.0-rc.4 the `#[aztec]` macro auto-injected `process_message(ciphertext, context)` on every contract. v4.3.0 dropped that and split it into the new `offchain_receive` (writes to the contract's offchain inbox) + `sync_state` (PXE-internal, processes the inbox into notes) pair. We initially manually ported the v4.1 `process_message` body onto each paylink contract as a back-compat shim — that worked but kept paylink wired to a deprecated auto-generated entry point.

The shim has now been **fully migrated to the upstream `offchain_receive` pattern**. See [Offchain message migration](#offchain-message-migration-process_message-shim--offchain_receive) under "Changes landed" for the concrete diff and call-site changes. Result: `sdk/paylink/direct` 3/3 ✓ on the new path. `sdk/paylink/email` refund + non-claim tests pass; remaining 5 ZK-claim happy-path failures are stale-fixture issues (blocker §6), unrelated to message delivery.

The historical shim notes are kept here for reference in case the next aztec-nr bump regresses anything in the offchain message path. The paylink shim was structured as:

```noir
#[external("utility")]
unconstrained fn process_message(
    message_ciphertext: BoundedVec<Field, MESSAGE_CIPHERTEXT_LEN>,
    message_context: MessageContext,
) {
    process_message_ciphertext(
        this_address, _compute_note_hash, _compute_note_nullifier,
        Option::<CustomMessageHandler<()>>::none(),
        message_ciphertext, message_context,
        this_address,  // recipient = contract itself
    );
    validate_and_store_enqueued_notes_and_events(this_address);
}
```

API drift observed during the shim work:
- `process_message_ciphertext` now takes 7 args (was 4): added `compute_note_hash` + `compute_note_nullifier` (split in aztec-packages #21639 from the old single `_compute_note_hash_and_nullifier`), `process_custom_message: Option<CustomMessageHandler<_>>`, and `recipient: AztecAddress`.
- `MessageContext` no longer has a `recipient` field (3 fields: `tx_hash`, `unique_note_hashes_in_tx`, `first_nullifier_in_tx`). TS side matches.
- `_compute_note_hash` / `_compute_note_nullifier` are auto-generated as `#[contract_library_method]` functions (see `aztec-nr/aztec/src/macros/aztec/compute_note_hash_and_nullifier.nr`) and can be passed by name.

### 3. zkPassport proof fixtures are stale (orthogonal to aztec bump)

4 tests in `sdk/paylink/zkpName` still fail, and 5 in `sdk/zkPassport/identityRegistry`. These are **not** v4.3.0 aztec issues — they're zkpassport circuit version drift.

Each fixture JSON in `packages/sdk/test/fixtures/zkPassport/` carries a `"version"` field:

| Fixture | `version` | Used by |
|---|---|---|
| `1/2/3/4_*.json` (root) | `0.8.1` | `zkPassport/identityRegistry.test.ts` |
| `compressed_fixture.json` | `0.14.1` | `paylink/paylinkService.test.ts` (passes because it's a unit test that only checks serialization) |
| `name/*.json` | `0.16.0` | `paylink/zkpName/{happy-path,fpc-benchmark}.test.ts` claim flow |

Current `@zkpassport/utils` dep in `packages/sdk/package.json` is `0.32.0`. The recursive-verifier vkeys baked into these proofs date from versions 16+ releases behind the current library. `paylink_zkp_name/src/utils.nr::verify_subproofs` checks `Poseidon2::hash(proof.vkey, 115)` against the circuit registry root — the hashes no longer match.

pnpm would have bumped `@zkpassport/utils` to `0.32.0` independently of the aztec bump, so these failures exist even if we hadn't touched `@aztec/*`. Fix is to regenerate fixtures with zkpassport's fixture-generation tooling at `0.32.0`, not a bump blocker.

`sdk/paylink/zkpName` and `sdk/zkPassport/identityRegistry` stay commented out in `ci-sandbox.yml` until someone regenerates the fixtures.

### 4. `capsules::load` scope argument — resolved

v4.3.0's "scoped capsules" change (#21533, commit `cc10c2a09d7`) added a required `scope: AztecAddress` argument to `capsules::load(contract_address, slot, scope)`. I initially set scope to `context.this_address()` in `alpha/lib/src/utils.nr:100`, which caused `None` returns from `load()` and `unwrap` panics in `std::option::Option::_is_some`.

Correct default: when the TS side constructs a `Capsule` via `new Capsule(addr, slot, data)` *without* passing the optional 4th `scope` argument, the PXE's capsule service defaults to `AztecAddress.ZERO` (`packages/pxe/src/storage/capsule_store/capsule_service.ts:36` — `(c.scope ?? AztecAddress.ZERO).equals(scope)`). So:

```noir
// before (wrong)
capsules::load(context.this_address(), CAPSULE_SLOT, context.this_address()).unwrap()
// after (matches TS default)
capsules::load(context.this_address(), CAPSULE_SLOT, AztecAddress::zero()).unwrap()
```

Result: the two alpha_account tests that failed on `entrypoint_with_intent` (capsule/intent flow) now pass — `sdk/alpha_account` 13/16 → 15/16 (+ 1 skipped). Followup 2026-04-22: the remaining skipped test (`alpha_paylink_deposit`) was unskipped and passed on first run — the compile-dep blocker its skip comment referenced had already been resolved by the vendor-noir-libs work. Final count: **16/16**.

### 5. `packages/sdk` + `packages/front-core` + `packages/backend` — resolved

The SDK-level v4.3.0 API drift is fixed. Notes on what changed so the next bump doesn't re-discover it:

- **`BaseWallet.simulateTx()` now returns `TxSimulationResultWithAppOffset`** (subclass of `TxSimulationResult`, adds `appCallOffset: number` + `getPrivateReturnValuesOfAppCall()`). Updated our `ObsidionWallet.simulateTx` and `_ObsidionWallet.simulateTx` overrides in `packages/sdk/src/obsidion/` to wrap the PXE result with `TxSimulationResultWithAppOffset.fromResultAndOffset(result, appCallOffset)`, where `appCallOffset = (feeExecutionPayload?.calls.length ?? 0) + 1` (same formula the upstream BaseWallet uses). Import moved from `@aztec/stdlib/tx` to `@aztec/aztec.js/wallet`.

- **`BaseWallet.completeFeeOptions` signature changed from positional to config object**: was `completeFeeOptions(from, feePayer, gasSettings)`, now `completeFeeOptions(config: CompleteFeeOptionsConfig)` with `{ from, feePayer?, gasSettings?, forEstimation? }`. The old `completeFeeOptionsForEstimation` helper is gone — pass `forEstimation: true` in the config instead. Updated call sites in `ObsidionWallet.simulateTx`, `_ObsidionWallet.simulateTx`, `ObsidionWalletTest.completeFeeOptions` override, and `ObsidionWalletTest.proveTx`.

- **`MessageContext.fromTxEffectAndRecipient` removed**, and the class no longer has a `recipient` field. Replaced with direct construction: `new MessageContext(txEffect.txHash, txEffect.noteHashes, txEffect.nullifiers[0])`. `txEffect.nullifiers[0]` is now typed as `Fr | undefined`, so asserted non-null with an explicit check.

- **`GasSettings.default(...)` renamed to `GasSettings.fallback(...)`** — same signature. Fixed at four call sites: `packages/sdk/src/services/PaylinkService.ts:585`, `packages/sdk/src/utils/simulatePublic.ts:61`, `packages/sdk/src/obsidion/ObsidionWallet.ts:269`, `packages/sdk/src/obsidion/ObsidionWalletTest.ts:185`, and `packages/front-core/src/hooks/useAccount.ts:256`.

- **`SignerlessAccount` removed from `@aztec/aztec.js/account`**. The pattern for signerless execution is now the `NO_FROM` sentinel (`import { NO_FROM } from "@aztec/aztec.js/account"`), handled by `DefaultEntrypoint` via `createTxExecutionRequestFromPayloadAndFee`. Dropped the `address.equals(AztecAddress.ZERO)` branch in `getAccountFromAddress` (both `ObsidionWallet` and `_ObsidionWallet`). Our custom `simulateTx` overrides now throw if given `NO_FROM` — callers with a zero address should route through `BaseWallet.simulateTx` / `BaseWallet.createTxExecutionRequestFromPayloadAndFee` directly rather than our override.

- **`wrapExecutionPayload` signature on `EntrypointInterface` / `Account` changed** from `(exec, options)` to `(exec, chainInfo, options?)`. Updated `alpha/account/ObsidionAccountEntrypoint.ts:170` to accept (and ignore) the new `_chainInfo` param, and forwarded it through `alpha/account/ObsidionAccount.wrapExecutionPayload`. The older non-alpha `ObsidionAccountEntrypoint` already had the right shape.

- **`getContractMetadata().isContractInitialized` renamed** to `initializationStatus`, now an enum (`ContractInitializationStatus.INITIALIZED | UNINITIALIZED | UNKNOWN`). Fixed at `ObsidionWallet.ts:119` and `ObsidionWalletBackend.ts:155` via `metadata.initializationStatus === ContractInitializationStatus.INITIALIZED`.

- **`DefaultAccountEntrypointOptions.feePaymentMethodOptions` is non-optional**, but `feeOptions.accountFeePaymentMethodOptions` is optional. Added `?? AccountFeePaymentMethodOptions.EXTERNAL` fallback in `ObsidionWallet.simulateTx`.

### 6. `paylink/email` ZK-claim happy path — stale zkJWT fixture (open, needs owner)

After the `vendor-noir-libs/` work + `offchain_receive` migration + chain-time `iat` helper, `test/paylink/email/` runs **9 passed / 5 failed**. All 5 failures are on the ZK-claim happy path; refund and negative-path claim tests pass.

**Failing tests:**

- `test/paylink/email/fpc-benchmark.test.ts` — `deposit → claim (Google JWT) with benchmark FPC`, `... benchmark_teardown FPC`, `... sponsor_zk FPC`
- `test/paylink/email/failures.test.ts` — `double claim fails (nullifier prevents replay)` (depends on a prior successful claim)
- `test/paylink/email/happy-path-zk.test.ts` — `deposit → claim_zk (pre-generated zkJWT proof)`

**Root failure:** `Assertion failed: caller mismatch: proof bound to different address` at `paylink_email.claim`. The fixture at `packages/sdk/test/fixtures/zkjwt/fixture.json` has a caller address **baked into its public inputs at generation time** (`public_inputs[0]`, hardcoded also in `packages/contracts/circuits/zkJWT/Prover.toml` as `caller = "0x00cedf87a800bd88274762d77ffd93e97bc881d1fc99570d62ba97953597914d"`). Tests spin up fresh accounts via `setupTest()` every run, so the submitting account never matches what the proof was made for → the contract's `assert(caller == msg_sender())` fails.

**Fixture metadata snapshot (as of 2026-04-22):**

- `public_inputs[0]` = `0x00cedf87a8...` — bound caller, address not produced by `getInitialTestAccountsData()`, so nothing in `setupTest()` can reproduce it.
- `public_inputs[4]` (`iat`) = `1776265403` → `2026-04-15 19:03` UTC. 7 days old. **Only the caller mismatch blocks currently**; `paylink_email/src/main.nr:112` has a `TODO` for the iat-vs-timestamp check, so the stale iat isn't asserted today. When that TODO lands, the iat will also need refreshing.
- `vk_base64` — verified the circuit's current VK hash is still `0x2812bd735948537ad215f1d3e49d3774064a44441e7773d72f21bb476f09de19` (matches `VKEY_HASH` in `paylink_email/src/main.nr:25`), so the vendored-libs rebuild did **not** change the zkJWT circuit's VK. The existing `vk_base64` bytes would still be valid after a regen as long as Prover.toml stays structurally the same — but proof + public_inputs must be regenerated for each new caller.

**What exists today for fixture regen:**

- `packages/sdk/scripts/jwt/generate-zkjwt-proof.mjs` — wraps `nargo compile` + `nargo execute` + (with `--prove`) `bb write_vk` + `bb prove` + `bb verify`. Drives the `Prover.toml` that already sits in `packages/contracts/circuits/zkJWT/`. Outputs land in `target/proof/{proof,public_inputs}.json` and `target/vk/vk`.
- Requires external `bb` binary (the aztec-bundled `bb.js` CLI lags behind); install via `bbup` and export `BB=/path/to/bb`. `NARGO` can be the default aztec-bundled nargo.

**What's missing (what the fixture-owner needs to write):**

1. A script that **populates `Prover.toml`** from a JWT chosen at generation time. Steps:
   - Pick a deterministic caller. Easiest candidate: one of the addresses returned by `getInitialTestAccountsData()` (since `setupTest()` derives `_accounts[0..2]` from these). Hardcode `RECEIVER_ACCOUNT_INDEX` (or whichever account does the claim in each test) so tests and fixture stay aligned.
   - Generate `nonce_preimage: Fr`, compute `nonce = poseidon2([nonce_preimage, caller])`.
   - Build a JWT payload using the **existing test keypairs in `packages/sdk/test/fixtures/jwks.json`** (the same ones the runtime Google/Apple cert-fetch interceptor returns), including `iat` in-window of chain time, `aud = GOOGLE_CLIENT_ID`, `nonce` as a decimal string.
   - Sign the JWT. Run `JwtInput` through `encodeJwtInput()` from `packages/sdk/src/email/utils.ts:50` — that already produces the field/BoundedVec shape the circuit expects.
   - Write Prover.toml with `caller`, `nonce_preimage`, `signature_limbs`, `public_key_limbs`, `public_key_redc_limbs`, `public_key_e`, `base64_decode_offset`, and `[jwt.header_and_payload]` as a BoundedVec (`len = N, storage = [byte array padded to max]`). The current Prover.toml is a good template.

2. A script that **packages `bb`'s outputs into `fixture.json`** (existing shape):
   ```json
   { "proof": string[], "public_inputs": string[], "vk_base64": string }
   ```
   From the three `bb` outputs: parse `proof.json` and `public_inputs.json` directly, read `target/vk/vk` as bytes and `Buffer.from(...).toString('base64')`. Write to `packages/sdk/test/fixtures/zkjwt/fixture.json`.

3. (Optional) A one-shot wrapper script that runs 1 → `generate-zkjwt-proof.mjs --prove` → 2 so `pnpm regen-zkjwt-fixture` is a single command.

**What will not change under the regen:** the circuit's VK hash (`VKEY_HASH` hardcoded at `paylink_email/src/main.nr:25`) — unless the zkJWT circuit itself is edited. The tests' `toZkProofClaimInput()` helper in `test/utils/zkJwtFixtureHelpers.ts` already handles the three-field shape, no changes needed there.

**Gotchas:**

- **Sandbox block-time drift.** When regenerating, pick the `iat` from the sandbox's chain timestamp (see `test/utils/email.ts::getChainTimestamp`), not `Date.now()`. Sandbox block time runs ~5× wall-clock and can land hours/days ahead of `Date.now()`. This is why `createJwtPayload` and `generateAppleSignInFixture` were patched to accept an explicit `iat` parameter.
- **VKEY_HASH is computed with `Poseidon2::hash(vkey, 115)` (not 114 or 116).** That's the `VKEY_HASH_SEP` constant. The deploy script's `refreshZkJwtVkeyHash()` recompiles zkJWT, derives the VK, computes the Poseidon2 hash, and patches `paylink_email/main.nr` automatically; the `EXPECTED_PAYLINK_CLASS_IDS` snapshot in `packages/core/src/constants/index.ts` (auto-gen section) is regenerated on the same chain.
- **`fixtureCaller()` helper is unused dead code.** The tests never check the fixture's caller against anything — claims always submit from whatever account `setupTest()` hands them. A more robust test design would either (a) derive the claiming account from `fixtureCaller()` (requires the fixture to also ship the secret key, which defeats the point), or (b) regen the fixture automatically against the test's chosen account in a `beforeAll`. Option (b) is the long-term fix but needs a bb binary available in CI.

**What's already committed that's useful for the owner:**

- `packages/sdk/test/utils/email.ts::getChainTimestamp(node)` — reads `node.getBlockHeader('latest').globalVariables.timestamp`. Already used by `emailRegistry.test.ts`, `emailRegistryObsidionAccount.test.ts`, and all three `paylink/email/*.test.ts` files for `until_claimable` / `from_claimable` derivation.
- `packages/contracts/contracts/paylink/paylink_email/src/main.nr` — uses the macro-generated `offchain_receive` for offchain note delivery (no custom port). The TS-side `PaylinkService.consumeNote` calls `offchain_receive([{ ciphertext, recipient, tx_hash, anchor_block_timestamp }]).simulate({from: escrow})`. See [Offchain message migration](#offchain-message-migration-process_message-shim--offchain_receive) for details.

### 7. `@obsidion/contracts` barrel is too heavy — CI pays for it (open, follow-up)

After splitting `@obsidion/contracts` out of `@obsidion/sdk` earlier this session, any consumer that imports from the package name (not a relative path) pulls in the full barrel: `src/services/utils.ts` static-imports 16 Noir JSON artifacts (`../artifacts/target/<contract>/<name>.json`), and `src/services/ContractService.ts` imports `@aztec/pxe/client/lazy`. So even a one-line `import { Network } from "@obsidion/contracts"` drags the whole runtime surface into the dependency graph at build time.

**Where this hurts:** `.github/workflows/ci-postgres.yml`'s `sender-discovery` job only needs the `Network` enum (a 7-line `enum` in `src/services/types.ts`) but to make `pnpm --filter @obsidion/contracts build` succeed in CI, we had to add: Aztec CLI install, Foundry install, `bash scripts/build_contracts.sh` (Noir compile), `pnpm --filter @aztec/pxe build`, then finally the contracts tsc. That's ~5–7 min on a cold branch, ~30s on a branch where `ci-sandbox.yml` has already populated the shared cache keys.

**Fix — add `@obsidion/contracts/types` subpath export:**

Add to `packages/contracts/package.json`:

```jsonc
"exports": {
  ".": { "import": "./dist/index.js", "require": "./dist/index.js" },
  "./types": { "import": "./dist/services/types.js", "require": "./dist/services/types.js" }
}
```

Consumers that only need `Network` / `NetworkType` / `NetworkMap` / `ContractName` etc. then do:

```ts
import { Network } from "@obsidion/contracts/types"
```

**Required scope — migrate existing call sites:** grep for `Network` imports from `@obsidion/contracts` (and the sibling types it re-exports) and flip them to the `/types` subpath. Known consumers to audit:

- `packages/backend/sender-discovery/app.ts` — the one that triggered this.
- `packages/backend/src/deploy.types.ts` — imports `ContractName`, `Network` from `@obsidion/sdk` which re-exports from contracts.
- `packages/backend/src/deploy.ts` — same.
- `packages/sdk/src/**` — dozens of call sites; many legitimately use the full runtime surface, but any that only touch types should move.
- `packages/front-core/src/**` — similar.
- `packages/mobile/obsidion/aztec-contracts-mobile/` + `sdk-mobile/` wrappers — would pass through the subpath export via `exports` re-mapping.

Each migrated site is a 1-line import change. The package-level change is 3 lines in package.json.

**Caveat — subpath alone does NOT fix the build.** `tsc -b` still compiles the whole project (including `utils.ts` with its 16 JSON imports). So `pnpm --filter @obsidion/contracts build` still requires the Noir artifacts present on disk. The subpath export only helps consumers skip the heavy graph at their own build/bundle time — but the contracts package itself still needs Noir in CI to produce the `dist/` tree. The subpath alone changes CI cost from "rebuild contracts from scratch" to "restore artifacts from cache + cheap tsc". For the deeper fix see the next bullet.

**Deeper fix (optional) — kill static JSON imports in `utils.ts`:** rewrite `getHardcodedArtifact` to `readFileSync` the artifact JSON from disk at runtime (resolving the path via `fileURLToPath(import.meta.url) + '../../artifacts/target/...'`). After this, `tsc -b` doesn't need the JSONs to succeed, so CI can build contracts without ever installing Aztec or running nargo. The tradeoff is losing bundler-level tree-shaking on the artifacts, but that's already broken because everything imports all 16. ~30 min of focused work; would let the postgres workflow drop the Aztec install + Noir compile steps entirely.

**Priority:** low-urgency, high-value. Current CI works (uses shared cache). The debt shows up any time a new backend service wants to import from `@obsidion/contracts` — that service's workflow either copies the Aztec/pxe/contracts build chain or reaches in via relative path. Both are wrong answers to "I just need a type."

## How to resume

```shell
# From the repo root

# 1. Verify current state
./scripts/build_contracts.sh -e account_modules email_registry paylink_email account
# Should end with: "All contracts built successfully!"

# 2a. (If tackling the email_registry chain) — start with the cheapest step
# Edit libs/jwt/Nargo.toml: base64 line → path = "../noir_base64_vendor"
./scripts/build_contracts.sh -c email_registry
# Iterate on remaining errors

# 2b. (If tackling the sdk / front-core TS drift)
cd packages/sdk && pnpm build
# Start with src/obsidion/ObsidionWallet.ts — fix simulateTx return type first,
# the PaylinkService/ServiceBase/TokenService errors should follow as knock-on cleanups.
# front-core has a single GasSettings.default line; fix alongside the sdk GasSettings sites.
cd ../front-core && pnpm build
cd ../backend && pnpm build   # inherits sdk fixes
```

## Reference: useful upstream sources

Pulled from `/Users/jack-sw/codes/aztec/aztec-packages` (checked out at `v4.3.0-nightly.20260421`):

- `noir-projects/aztec-nr/uint-note/src/uint_note.nr` — new `UintNote::partial` / `PartialUintNote::complete` / `complete_from_private` signatures.
- `noir-projects/aztec-nr/aztec/src/oracle/capsules.nr:17` — `capsules::load(addr, slot, scope)` signature.
- `noir-projects/aztec-nr/aztec/src/macros/functions/initialization_utils.nr` — `mark_as_initialized_*` public API.
- `noir-projects/aztec-nr/aztec/src/macros/functions/mod.nr` — the `external` / `internal` / `view` / `only_self` / `authorize_once` attribute macros.
- `noir-projects/aztec-nr/aztec/src/macros/internals_functions_generation/external/public.nr:134` — `unconstrained fn $fn_name($params) -> pub $return_type` confirms `pub` on entry-point return types is auto-added by the macro (only needed manually on `#[view]` functions where the macro expansion path differs).
- `noir-projects/noir-protocol-circuits/crates/types/src/point.nr` — the `Point` / `EmbeddedCurvePoint` relationship and the `is_infinite` field removal.
- `noir-projects/noir-contracts/contracts/app/token_contract/src/main.nr` — upstream reference contract for the v4.3.0 syntax.

Diff stat for the aztec-nr changes between the two versions: ~5,000 insertions, ~2,200 deletions across 130 files (`git diff v4.1.0-rc.4..v4.3.0-nightly.20260421 --stat -- noir-projects/aztec-nr/`). The contract-authoring surface changed little beyond what's documented above; the bulk of the diff is inside `state_vars/delayed_public_mutable.nr`, `messages/`, `context/private_context.nr`, and internal oracle plumbing that contracts don't touch directly.
