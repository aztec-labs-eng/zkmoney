---
title: Derisking a fast migration to Aztec v5.0.0
---

# Derisking a fast migration to Aztec v5.0.0

*Historical record: the migration this plan derisked is complete — the repo pins Aztec v5.0.1 throughout (package.json, Nargo.toml `tag = "v5.0.1"`, CI `AZTEC_VERSION: 5.0.1`).*

**Goal (as written, 2026-07):** v5.0.0 stable shipped 2026-07-14 while the repo pinned
`v4.3.0-nightly`. Decided 2026-07-15: development proceeded on v4.3.0; the public RELEASE ships on
v5. The flip was a **release gate**, landing when the rest of the stack (oxide deployments, mobile
forks) rolled — development never waited for it. Because release is v5-only, no v4→v5 account
upgrade path is carried, and the authwit-rework account-class event landed with the flip so
released accounts are born on the final class (pre-flip v4 accounts were dev/test artifacts). This
plan's job was to make the flip a short, boring PR: all new code was written v5-shaped (§3), and
the standing spike branch (§4) kept the drift measured instead of guessed.

**The unfair advantage:** aztec-kit and demo-wallet were already on v5 nightlies (aztec-kit on
`5.0.0-nightly.20260713`, one day before stable). Every pattern the web wallet needed already had
a working v5 twin.

## 1. Sequencing reality

- The SDK/PXE version must match the node/rollup it talks to, so testnet/production integration is
  **gated on oxide rolling its deployments (and our vendored pin) to a v5-compatible cut** — now a
  launch-critical external dependency; confirm timing with oxide immediately.
- **All development ran on the v4.3.0 sandbox** (full oxide stack available). Only the
  `spike/aztec-v5` branch (§4) used a v5 local network, for its own validation.
- The **mobile forks are the long pole** (`bb-rn.js`, `foundation`, `acvm_rn_js`, `noirc_abi_rn`,
  simulator — all forked per upstream version). With v5-for-everything they are now **on the
  launch critical path for mobile parity** — that track needs an owner and a start date now, not
  at migration time. The web wallet has **zero forks** (upstream WASM) and is not blocked by them.
- Class IDs change with the aztec-nr bump → all contracts redeploy → address-registry entries and
  the vendored-oxide parity pins (`expectedGitSha`, class-id drift sentinels) re-pin. Combined
  with the authwit rework this is exactly **one** account-class event: the new class ships on v5
  with `authorize_intents` built in, and no legacy-class support is carried
  ([impl plan §2](./07-implementation-plan.md#2-remaining-path-ordered-each-item-has-an-acceptance-criterion)).

## 2. Known v4.3.0 → v5 drift inventory

Collected from the aztec-kit/demo-wallet comparison; treat as the checklist seed, extend on the
spike branch.

| Area | v4.3.0 (pre-flip) | v5 (aztec-kit / demo-wallet) |
| --- | --- | --- |
| **Note tag sender** | Noir oracle `set_sender_for_tags(user)` available (used by paylink contracts; `docs/fees/fpc.md` §4.4 prescribes it) | **Removed from Noir.** Set from TS: `send({ sendMessagesAs: user })` — the option already exists in v4.3, so the TS form works on both |
| Wallet class | `ObsidionWallet` over `@aztec/pxe/client/lazy` `createPXELazy` | `@aztec/wallets` `EmbeddedWallet`; `createPXE` + explicit store (demo-wallet's `wallet-service.ts`) |
| KV store | default IndexedDB / injected store | `AztecSQLiteOPFSStore` (`@aztec/kv-store`), optional sqlite3mc encryption (aztec-kit's `embedded-wallet.ts`) |
| Noir message delivery | `MessageDelivery.ONCHAIN_UNCONSTRAINED` constant | builder `MessageDelivery::onchain_unconstrained().with_sender(x)` |
| Authwit TS API | `account.createAuthWit(...)` shapes per our SDK | `wallet.createAuthWit(addr, {caller, call})` / `{consumer, innerHash}` (aztec-kit's `subscription-fpc.ts`) |
| Simulation result | v4 shapes | `publicInputs.numberOfPublicCallRequests()`, `gasUsed.totalGas` (aztec-kit's `subscription-fpc.ts`) |
| Args hashing | verify | `HashedValues.fromCalldata/fromArgs`, `computeCalldataHash` vs `computeVarArgsHash` phase split |
| External fn macros | `#[external(...)]` | same — Noir port largely mechanical |
| `NO_FROM` | exported from `@aztec/aztec.js/account` | same concept; confirm import path |
| WASM ACVM init race | `WASMSimulator.init` re-ran `initAbi()/initACVM()` per call — carried as a local simulator patch (a backport of aztec-packages#23681) | Fix shipped upstream (v5.0.1 memoizes the WASM init) — the patch was dropped at the flip |

## 3. Write v5-shaped code now

Rules for all new web-wallet-track code (enforced in review):

1. **Never call `set_sender_for_tags` in new Noir.** The new FPC entrypoint tags via TS
   `sendMessagesAs` (aztec-kit already proves this exact pattern for a NO_FROM FPC tx). The
   existing paylink contracts keep their oracle call until the port — inventory them
   (`paylink_*/src/main.nr`) as a known migration line-item with the TS option as the landing.
2. **One import chokepoint.** New platform code imports Aztec types/clients through a small
   `src/platform/aztec/` barrel (wallet creation, store creation, node client, authwit helpers) —
   the drift table above then lands in one file, not across features.
3. **Copy aztec-kit's shapes** for the new SDK helpers (FPC call building, gas calibration,
   store options) rather than inventing v4-flavored ones — the port becomes a find/replace of
   import paths plus the wallet-class swap.
4. **OPFS store from day one** (demo-wallet pattern): it's both the better browser persistence
   *and* the v5-native store, removing a migration-time data move.

## 4. The standing spike branch

Open `spike/aztec-v5` now; rebase weekly; CI job (allowed-failure) builds it so drift is measured,
not guessed:

1. `pnpm bump` (`scripts/update_versions.sh`) to `5.0.0` → build the chain
   `core → contracts → sdk → backend` and catalog every break into the §2 table.
2. Contracts: bump aztec-nr, mechanical fixes (MessageDelivery builder, any macro changes),
   recompile, `pnpm codegen`; record new class ids; run the contracts + sdk sandbox suites
   against a v5 `aztec start --local-network`.
3. Port the Spike-B contracts (authwit + FPC) — this is the real test that our new protocol
   surface is version-portable.
4. Web wallet on the branch: swap the chokepoint barrel to v5 (`EmbeddedWallet`/`createPXE` +
   OPFS store), run the full local Playwright suite ([test plan §1](./08-test-plan.md#1-local-stack-sandbox)).
5. Out of scope for the branch: mobile forks (tracked separately — they gate mobile's flip, not
   web's), vendored-oxide bump (moves when oxide moves).

**Exit criterion:** the branch's delta is documented, mechanical, and CI-green on sandbox for
contracts + sdk + web-wallet. At that point "migrate quickly when oxide rolls v5" is a rebase +
redeploy, and the remaining risk is mobile-fork schedule, not discovery.

## 5. Watch items

- `Fr.fromBufferReduce` and `deriveKeys` must be bit-identical across the bump — the PRF golden
  vectors ([test plan §2](./08-test-plan.md#2-unit-vitest)) are the tripwire; any change there is
  an address-compatibility break and blocks the migration until resolved.
- WebAuthn witness layout (`WebAuthnAlphaAuthProvider` packing) and the account's in-circuit
  verifier must move together — they're pinned by the account-contract class, so they change at
  the redeploy boundary, never independently.
- The v4→v5 flip likely lands close to (or as part of) new-account-class rollout from the authwit
  rework — combining both into one class migration halves the number of "new addresses for new
  accounts" events users experience.
