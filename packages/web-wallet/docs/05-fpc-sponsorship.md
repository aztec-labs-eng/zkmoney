---
title: Fee sponsorship — existing systems reference
---

# Fee sponsorship — existing systems reference

Reference for the fee systems that already exist and the external code the SDK work ports from.
**The target design is [10-fpc-eligibility](./10-fpc-eligibility.md) (`ClaimFPC`)**; build order
is [roadmap P1/P2](./07-implementation-plan.md#2-remaining-path-ordered-each-item-has-an-acceptance-criterion).

## 1. ObsidionFPC / App-Attest (mobile production — do not touch)

Contract: `packages/contracts/contracts/fee_paying/obsidion_fpc/src/main.nr`. Storage: `admin` +
one packed `DelayedPublicMutable Config { max_fee, trusted_vkey, trusted_root }` (single
historical read per private call — a deliberate property; `config.nr` documents it).

Its production entrypoint `fee_entrypoint_sponsor_zk` is a **nested** call — the user's account
is the tx entrypoint and dispatches it from the `AppPayload`, so `msg_sender()` is the account.
It verifies a recursive UltraHonk proof of an Apple App Attest cert chain binding the caller's
`tpk_m`, date freshness (anchor-day ±1h), a per-day Schnorr approval (`tx_index <
MAX_DAILY_TX = 100` — note `docs/fees/fpc.md` says 1000; the code says 100), pushes a replay
nullifier, then `set_as_fee_payer()` + `end_setup()`. App Attest happens once at device
enrollment, fully client-side; the `fees` backend only deploys/funds FPCs
(`packages/backend/fees/src/FPCManager.ts` — it operates a fleet: SponsoredFPC, PasswordFPC,
ObsidionFPC, and will operate `ClaimFPC`).

Why the web wallet can't use it: no App Attest in browsers, and the entrypoint reads
`get_public_keys(msg_sender())` — it structurally requires the account-as-entrypoint topology.

Sibling FPCs (context): `sponsor_fpc` (unconditional, dev-only, NEVER production), `password_fpc`
(backend automation). The FPC lib (`contracts/libs/fpc/src/lib.nr`) carries reusable freshness /
Schnorr-approval helpers plus dormant quote-signer code.

## 2. aztec-kit `SubscriptionFPC` — the SDK-side reference

`~/Repos/aztec-kit/packages/contracts/aztec/noir/subscription-fpc/` +
`packages/contracts/aztec/lib/subscription-fpc.ts`. The **contract shape is superseded** by
`ClaimFPC` (single-call dispatch and per-config subscription notes don't fit our flows — see
[10 §2–3](./10-fpc-eligibility.md#2-contract-shape-decided-2026-07-15-a-separate-fpc-not-new-obsidionfpc-entrypoints));
what remains authoritative is the **TS layer**, the working reference for roadmap P1:

- `from: NO_FROM` send options making the FPC the tx entrypoint (`subscription-fpc.ts:259-269,
  322-332`); `NO_FROM` is exported by our `@aztec/aztec.js` v4.3.0.
- `buildNoirFunctionCall` (`:179-194`): TS `FunctionCall` → Noir struct, with the load-bearing
  phase split — public → `computeCalldataHash([selector, ...args])`, private →
  `computeVarArgsHash(args)` — and `buildExtraHashedArgs` (`:201-207`) supplying the
  `HashedValues` so the PXE can reconstruct args from hashes.
- `send({ sendMessagesAs: user, additionalScopes: [user, fpc] })` — TS-side note-tag sender
  (never `set_sender_for_tags` in Noir; removed in v5).
- Gas calibration: NO_FROM txs need explicit `gasSettings`; aztec-kit pins overhead constants
  with a sim-only admin `calibrate` entrypoint + `fpc-overhead.test.ts`. Port the harness shape
  when gas UX matters (post-e2e).

Porting hazards: aztec-kit is on `@aztec/*` v5 nightlies — write against our v4.3.0
`ObsidionWallet` (no `@aztec/wallets`), and verify the v4.3.0 shapes for `HashedValues`,
simulate-result fields, and the `MessageDelivery` constant form
([roadmap U2](./07-implementation-plan.md#3-genuine-unknowns-flagged-resolve-dont-assume)).

## 3. Why `ClaimFPC` has no shared mutable state

Any FPC-owned note that multiple users consume concurrently (aztec-kit's `SlotNote`) races on its
nullifier: N concurrent subscribers all prove against the same note, the first inclusion burns
it, and the other N−1 transactions are dropped as duplicate-nullifier and must fully re-prove —
under campaign load, a global onboarding serializer. `ClaimFPC` therefore derives eligibility
from a per-user witness (the NameClaim + bootstrap binding) with a per-account nullifier and
keeps the whitelist in delayed-mutable config — no shared notes anywhere. Per-user
`SubscriptionNote` decrements only self-race (one user's parallel sponsored txs), which the
client serializes.
