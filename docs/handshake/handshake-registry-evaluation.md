---
title: HandshakeRegistry Evaluation — Send-to-New-User Flavors Compared
date: 2026-07-02
---

# HandshakeRegistry Evaluation — Send-to-New-User Flavors Compared

Evidence from the two-PXE spike
([plan](../plans/2026-07-01-001-test-handshake-registry-two-pxe-spike-plan.md); tests under
`packages/sdk/test/handshake/`), run against a live `aztec start --local-network` sandbox at
`v5.0.0-nightly.20260701` with fresh (non-genesis) accounts and all fees paid by the sponsored
FPC. Every number below comes from the tests' tx-tally recorder in green runs.

## Verdict

Adopt constrained delivery for AssertedToken's notes **and** its `TransferEvent`. **Adopted
2026-07-02:** both flips are applied in the `vendor/oxide` working tree (commit pending on the
oxide side, alongside the in-flight v5 migration WIP), and
`packages/sdk/test/handshake/nonInteractiveHandshake.test.ts` now runs the full non-interactive
journey on the production AssertedToken as regular, CI-runnable coverage — including a fact the
spike's stretch never exercised: the reverse-direction spend-back bootstraps its own handshake,
so the original sender discovers the return by pure sync as well. The pre-adoption contrast tests
(unconstrained leg 2, env-gated stretch) are retired; their measured behavior is preserved below
and in git history.

The stretch test proved the entire adoption cost on the contract side is **two one-word flips** —
`MessageDelivery::onchain_unconstrained()` → `onchain_constrained()` in `deliver_note`
(`vendor/oxide/noir-projects/asserted_token_contract/src/delivery.nr`) and in the TransferEvent's
`deliver_to` (`main.nr`, `transfer_private_to_private`) — after which a brand-new user on a
separate PXE discovers a TEE-attested transfer **and its event** by pure PXE sync from the very
first payment: no `registerSender`, no offchain message, no recipient transaction, with TEE
`validate_note` running unchanged at discovery time. Even the L1-deposit→L2-claim funding path
worked under constrained delivery. XMTP stays for conversation and notification UX but stops
being a discovery dependency.

The event flip matters as much as the note flip: the TransferEvent feeds the wallet's
incoming-transfer flow (activity feed, notifications), so "money arrives but the event doesn't"
is a product bug, not a nuance. Measured with only the note flipped: the first payment's note is
discovered but its event is NOT — the event's tag derivation reads *committed* handshake state,
which the same tx's bootstrap has not committed yet, so the first event falls back to legacy
sender-scoped tags (second and later events ride the committed handshake fine). Flipping the
event to constrained as well makes the first payment fully visible (event count 1 after transfer
one, 2 after transfer two — measured).

## Transaction tally (measured)

Send-to-new-user, per flavor. "Infra" is one-time setup, not per-relationship.

| | Non-interactive (constrained / HandshakeRegistry) | Interactive (current unconstrained) |
|---|---|---|
| Sender txs per send | 1 (first send to a pair auto-bootstraps the handshake inside it) | 1 |
| Recipient txs before spending | 0 | 0 |
| Recipient's first tx | spend-back (account init folds in via `entrypoint_setup`) | same |
| Offchain exchange required | recipient's **address** only (sender needs it to send) | sender's address must ALSO travel to the recipient, who must `registerSender` it before sync finds anything |
| One-time infra | HandshakeRegistry class+instance publication (2 txs, idempotent) | none extra |

The headline tx count is a tie — the real differences are in discovery inputs, failure modes, and
ordering, below.

## First-time-recipient UX, side by side

Non-interactive (leg 1, `nonInteractiveHandshake.test.ts`): the recipient installs the wallet
(keys exist only on their PXE), and the incoming balance appears on the next sync. Nothing else.
The sender's single transaction emitted everything discovery needs (registry note + recipient-
keyed encrypted log; the recipient recovers the shared secret via its own ECDH and derives tags).

Interactive (leg 2, `interactiveOffchain.test.ts`): pure sync shows **zero balance**. The
recipient must first learn the *sender's* address through some offchain channel and call
`registerSender` — only then does the tag scan surface the note. The burden is symmetric: when
the recipient later pays the sender back, the sender must `registerSender` the recipient to see
the return. Every new counterparty direction needs an offchain address exchange.

## Offchain-channel dependency

A contracts bump quietly changed the interactive flow's shape: AssertedToken's `TransferEvent` is
now delivered `onchain_unconstrained` (`main.nr` `deliver_to(to, ...)`), so **no offchain
ciphertext envelope exists anymore** — `sendToken` returns `transferEventMessage: undefined`, and
the SDK's `TokenTransferEventMessage` / `consumeTransferEventAndVerifyClaims` machinery (and
`tokenEvent.test.ts` asserting it) is vestigial. XMTP's only remaining discovery role is carrying
the sender's address so the recipient can `registerSender`. If that message never arrives (no
XMTP identity, recipient offline forever, message lost), the funds sit undiscovered even though
they are on-chain. The handshake flavor has no such failure mode — discovery inputs live entirely
on-chain.

v5 tag derivation (aztec-nr `tag.nr`) reuses an **existing** handshake for unconstrained
delivery too — measured: after the handshake is committed, even the unconstrained TransferEvent
becomes sync-discoverable. But the *first* payment's event misses the handshake (the bootstrap is
uncommitted within its own tx) and stays invisible to sync — which is why the event needs the
constrained flip too (see Verdict).

## Constrained-delivery ordering constraints

From the vendored `e2e_constrained_delivery.test.ts` (protocol-level, applies to any adoption):

- Sends to one `(sender, recipient)` pair are strictly ordered — every send emits a nullifier
  keyed on `(sender, recipient, secret, index)`. Two txs fired in parallel to the same recipient
  collide and one is rejected. Product surface: serialize sends per recipient (a per-recipient
  send queue in the wallet); parallel sends to *different* recipients are unaffected.
- Multiple sends to one recipient in a *single* tx work (batched), but only on an
  already-established handshake.
- A same-tx batch that bootstraps a brand-new recipient re-handshakes each message onto separate
  secrets (the reuse decision reads committed state). Messages stay discoverable, but sequencing
  starts over per secret — avoid multi-send-to-new-recipient batches.

## Stretch outcome and adoption cost

The flips (`RUN_STRETCH=1`, `assertedConstrained.stretch.test.ts`) passed with no other changes:

- Contract: one word in `deliver_note` plus one word in the TransferEvent `deliver_to`. The TEE
  signature stays embedded in the note; recipient validation reads TEE DA components from the
  on-chain tx effect, so nothing TEE-side changes. Note-only was also tested: money always
  arrives, but the first payment's event is lost to sync discovery — flip both.
- In the bootstrap tx the constrained event may sit on a separate handshake secret from the note
  (the same-tx reuse decision reads committed state — the vendored e2e documents this); that
  splits sequencing across two secrets in the first tx only and does not affect discoverability.
- Class ID changes → AssertedToken redeploy. Fine under the pre-release fresh-install posture;
  coordinate with oxide's deployment identity.
- One-time per network: publish the HandshakeRegistry standard contract (class + instance;
  `~10`-line idempotent helper, see `packages/sdk/test/handshake/helpers.ts`) — worth adding to
  the `deploy.ts` bootstrap.
- Wallet follow-ups (not blocking): delete the vestigial offchain-envelope machinery in
  `TokenService`; remove the XMTP discovery-payload dependency from the transfer flow; retire the
  bridge-relayer `registerSender` setup once claims also ride handshakes.

## Environmental findings (incidental, hit during the spike)

- `wonderland_token`'s class publication needs 56480 DA gas against the sandbox's 55882 per-tx
  admission limit — it cannot deploy on a stock sandbox at this nightly, which currently breaks
  the existing wonderland-based sdk suites on a fresh sandbox (verified with a control run of
  `alpha_account.test.ts`). Leg 1 ran on the upstream v5 `Token` (same constrained delivery,
  15KB packed bytecode) instead.
- Schnorr fixture accounts cannot execute payloads containing public calls through
  `ObsidionWallet` ("Failed to get a note" in the entrypoint) — public-initializer deploys and
  the AssertedToken sandbox bring-up fail from fixtures; fresh alpha accounts handle everything.
  This breaks `setupAssertedTokenSandbox` (and therefore `tokenEvent.test.ts`) on a fresh sandbox
  today.
- Two oxide-bump drifts in the shared test harness were fixed in passing
  (`assertedTokenOxideSandbox.ts`): `TEEPortal.deposit` lost its `data` parameter (the old extra
  argument swallowed `waitForReceipt`, so the Deposit event never surfaced), and the claim
  operation's field is now `messageSecret` (was `sharedSecret`).
- Creating accounts on a second PXE requires re-pointing the `ContractService` singleton at that
  PXE first (`ObsidionAccountContractManager` registers through the singleton); see
  `createFreshAccount` in `packages/sdk/test/handshake/helpers.ts`.

## Recommendation

1. Flip AssertedToken's note delivery AND its TransferEvent delivery to `onchain_constrained` in
   oxide and redeploy (two words + class ID change; pre-release posture makes this the cheapest
   it will ever be). Note-only is not enough — the first payment's event would not surface.
   **Done in the vendored working tree 2026-07-02; commit the oxide side and redeploy.**
2. Publish the HandshakeRegistry in every network bootstrap (idempotent, two txs, one-time).
3. Add a per-recipient send queue (or reuse the existing tx-queue semantics) to respect strict
   per-pair ordering; never batch multiple sends to a brand-new recipient in one tx.
4. Keep XMTP for chat, payment requests, and notification hints; remove it from the discovery
   path and delete the vestigial `TokenTransferEventMessage` machinery.
