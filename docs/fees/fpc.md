---
title: Fee Sponsorship
---

# Fee sponsorship

zk.money uses several fee-sponsorship mechanisms, but they are not interchangeable. ClaimFPC is the
web wallet's claim-gated Aztec L2 transaction entrypoint; the account-service paymaster sponsors
ERC-4337 operations on L1 during onboarding; and SponsorFPC is an unrestricted Aztec L2 fee payer
reserved for development and sandbox use.

| Mechanism               | Layer and client                                  | Eligibility and scope                                                                                                                                                    | Production role                                                                               |
| ----------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| ClaimFPC                | Aztec L2; web wallet                              | An L1 NameClaim creates a per-account subscription; later batches consume a use from that subscription and every dispatched call must satisfy an immutable Merkle policy | Web fee payment                                                                               |
| L1 onboarding paymaster | Ethereum L1; account-service                      | A gated ERC-4337 `PackedUserOperation`; production uses Pimlico's verifying paymaster and bundler                                                                        | Gasless L1 account onboarding and allowed account updates; not an Aztec FPC                   |
| SponsorFPC              | Aztec L2; simulator and explicit development mode | No credential, quota, call policy, or fee ceiling in the contract                                                                                                        | Development and sandbox only; never a production sponsorship policy                           |

`oidc-jwk-cron` uses the password-gated PasswordFPC to pay for OidcKeyRegistry updates, and on
testnet+ PasswordFPC also pays for the contract deploy itself — bootstrapped ahead of the deploy
graph so the deploy admin, a governance key, never holds fee juice. PasswordFPC is otherwise outside
the scope of this document. See the
[JWK cron fee setup](../../packages/backend/oidc-jwk-cron/jwk-cron.ts#L113) and
[PasswordFPC contract](../../packages/contracts/contracts/fee_paying/password_fpc/src/main.nr).

These files show how each mechanism is used:
[web ClaimFPC onboarding](../../packages/web-wallet/src/features/onboarding/claimSponsorship.ts), the
[account-service paymaster](../../packages/backend/account-service/src/services/paymaster/paymaster_service.ts),
and the
[SponsorFPC contract](../../packages/contracts/contracts/fee_paying/sponsor_fpc/src/main.nr).

## 1. ClaimFPC: web rail-gated sponsorship

ClaimFPC is the web wallet's FPC and transaction entrypoint. Transactions are sent with
`from: NO_FROM`; ClaimFPC validates a batch, becomes the fee payer, and dispatches the allowed
private calls. Its configuration is immutable, so changing the eligibility constants, the rails, the
SIPA pins, or the fee prices requires deployment and funding of a new instance. See
[ClaimFPC contract overview and storage](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L44)
and [ClaimFPC config](../../packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr#L83).

### 1.1 Rails

A **rail** is one sponsorship offer of a deployment: a gate that admits users, a Merkle policy
bounding what their batches may carry, an allowance, and a refill window. The immutable config holds
four rail slots (`MAX_RAILS`), and a deployment configures as many as it needs; a zero
`gate_selector` marks an unused slot. Rails are independent — a user may hold a subscription on
several at once, each with its own note, its own allowance, and its own
one-subscription-per-identity nullifier. See
[`Rail` and `rail_at`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr#L62).

The shipped deployment configures two, in this order (the order IS the `rail_id`):

| `rail_id` | name                     | gate         | policy                          | allowance                     |
| --------- | ------------------------ | ------------ | ------------------------------- | ----------------------------- |
| 0         | `registration-broadcast` | NameClaim    | open (`BY_ANY`) | 1 use, never refills          |
| 1         | `registered`             | Registration | open (`BY_ANY`) | 100 uses, refills daily       |
| 2         | `voucher`                | none         | open (`BY_ANY`) | 1 use per gift, never refills |

All three carry the same policy: the rails differ by WHO gets in and HOW MUCH, not by what a batch
may carry. The broadcast rail is bounded by its allowance alone. A NameClaim signature is cheap for
the account-service to hand out and says nothing about whether the user paid for their tag, so it
buys exactly one batch, ever, with no refill. What that batch carries is deliberately open:
registration is an evolving flow, and one caps-bounded batch per L1 account is the whole exposure
whether it dispatches one call or five. Everything the product sponsors afterwards rides the open
rail, which refills and whose gate waits for the NamePortal's attestation that the registry actually
holds a name for the account. See
[`CLAIM_FPC_RAILS`](../../packages/tooling/l2-contracts-deployer/src/claimFpcConfig.ts#L130) and
[per-rail entry construction](../../packages/tooling/l2-contracts-deployer/src/claimFpcConfig.ts#L408).

The voucher rail has no gate anyone can pass. An open-rail subscriber hands one use to another
address with `gift_voucher`, and the single-use note lands here; whoever holds that address's keys
spends it through `sponsor` like any subscriber (§1.10).

Clients declare a rail by NAME, never by id. The deployment publishes its rails in the ClaimFPC
record's policy manifest (version 2: one entry per rail, each with its name, gate kind, and policy),
and `railByName` resolves the name to the `rail_id` the entrypoints take. A name the deployment does
not offer fails loudly instead of producing a batch the FPC refuses. See
[`railByName`](../../packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts#L418),
[the manifest shape](../../packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts#L89), and
[the wallet's declared names](../../packages/web-wallet/src/features/onboarding/rails.ts).

### 1.2 Entrypoints and gate dispatch

ClaimFPC has exactly two sponsorship entrypoints, and both take the `rail_id` they ride:

1. `subscribe(rail_id, …)` runs the rail's gate, creates the account's subscription note for that
   rail, sets a one-hour expiration, pays for the first batch, and dispatches it.
2. `sponsor(rail_id, …)` consumes one use of that rail's subscription, pays for a later batch, and
   dispatches it.

`subscribe` names no gate. It calls the selector the rail's config carries as a private self-call on
itself and receives a `GateReceipt` — the L2 address the gate admits, the identity the rail's
nullifier is keyed on, and what the gate's own execution cost. The entrypoint then asserts the
receipt names the address being subscribed, pushes the `(identity, rail_id)` nullifier, and mints
the note. A gate only attests; every state change stays in `subscribe`, so a gate cannot mint
anything by itself. Adding a rail is therefore a new gate function plus a config value, with no
change to the entrypoint or its ABI. The gate's witnesses ride the transaction's hashed args and
`subscribe` carries only their hash, which is what keeps one ABI for every gate. See
[`subscribe`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L172),
[`GateReceipt`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/gate.nr#L17), and
[`buildClaimSubscribePayload`](../../packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts#L619).

Gates are `#[external("private")] #[only_self]` functions, so they have a selector the config can
name and the artifact can publish — the deploy derives each rail's `gate_selector` from the artifact
it is about to deploy rather than transcribing it. See
[`gateSelector`](../../packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts#L171).

### 1.3 The NameClaim gate

The shipped gate verifies two signatures. The configured domain owner must have signed the L1
`NameClaim` for the CREATE2-derived OxideAccount, and the bootstrap key must sign a binding to the
specific L2 user address. The identity it reports is that L1 account — not the L2 address (a leaked
bootstrap key must not mint unlimited subscriptions across fresh L2 addresses) and not the claim
digest (retries differ only in deadline). Because the whole witness set is reconstructible from the
master secret plus public L1 data, it survives a rollup migration. ClaimFPC knows nothing about
accounts: when the sponsored operation needs the account's authorization, the client includes the
account's `authorize_intents` call in the same batch, built client-side — a fresh user needs no
funds and no prior tx. See
[`_gate_name_claim`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L252).

### 1.4 The registration gate

The open rail's gate is the NameClaim gate's structure over a different L1 fact. `NamePortal.notify`
reads the `NameRegistry`'s `nameOf` and sends an L1→L2 message attesting that an L1 OxideAccount
holds a name. That message names **no L2 address**, so consuming one admits nobody by itself; the
gate derives the same OxideAccount from a bootstrap key by CREATE2, consumes the message for it, and
then requires that key's signature over the L2 address being subscribed. Deriving the owner rather
than taking it is what stops a caller pointing the content at somebody else's registration; the
binding signature is what stops an observer of the (public) message subscribing an address of their
own. The identity the receipt reports is the OxideAccount, so a holder's allowance is one
subscription per rail however many L2 addresses they point it at.

`config.name_portal_address` is the only sender the gate accepts — the content is public and
`notify` is permissionless, so any other L1 address could emit the same bytes, and pinning the
sender is the whole difference between that and the registry's own state.

The message layout is
`abi.encodeWithSignature("name_ownership_verified(address,bytes32)", owner, nameHash)`,
sha256-compressed to a field, with the published zero secret. Noir and TypeScript pin the same
cross-language vector.

**The message is not the limiter.** `notify` is permissionless and repeatable, and an Inbox leaf
commits its own index, so a second `notify` for the same owner mints a second consumable message.
The rail's one-subscription-per-identity nullifier is what bounds admission. That repeatability is
also load-bearing: it is how the rail re-opens after an FPC roll or a rollup migration, and how an
already-registered account is back-filled.

Every witness except the binding signature is public — the leaf index comes from the Inbox's
`MessageSent` logs, the spending secret is a published constant, and the owner and name are read
from L1 — and the signature re-derives from the master secret. So a wallet restored from the master
secret alone rebuilds the whole set by scanning, and the gate needs no account call at all: a
subscribe on this rail carries `authorize_intents` only when the operation it dispatches needs the
account's intent authorization. See
[`_gate_registration`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L319),
[`name_ownership_content_hash`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/registration.nr#L14),
and [`findRegistrationMessage`](../../packages/sdk/src/services/registrationMessage.ts).

The sdk's sandbox suite covers the gate without a deployed portal: it sends the message itself from
an anvil EOA pinned as `name_portal_address`, and since the gate checks only the sender, an EOA is a
faithful portal for it. See
[`sendRegistrationMessage`](../../packages/sdk/test/utils/claimFpcFixture.ts#L132) and
[`registrationRail.ts`](../../packages/web-wallet/src/features/onboarding/registrationRail.ts).

### 1.5 General `sponsor` batches

After subscription, `sponsor` is the general fee-sponsorship entrypoint. It accepts up to five
private calls, consumes one use of the named rail's subscription, applies the batch's policy-derived
fee ceiling, sets a one-hour expiration, becomes the fee payer, and dispatches the calls in order. A
batch consumes one quota use regardless of how many allowed calls it carries. An empty primary call,
a non-top-level invocation, an unconfigured `rail_id`, a missing subscription for that rail, an
invalid policy witness, or an excessive declared fee are rejected. See
[`sponsor`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L358) and
[entrypoint preamble and dispatch](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L493).

### 1.6 Per-rail quota and refill

Each rail carries its own `max_tx` and `refill_period`. The `subscribe` transaction consumes the
first use, so the note it inserts starts with `max_tx - 1` remaining. Every later `sponsor` on that
rail pops the rail's note and either decrements it or, if it is exhausted and at least one refill
period has elapsed since `refilled_at`, refills it to `max_tx - 1` after consuming the current
transaction. If uses remain, elapsed time alone does not reset the note.

Every timestamp the contract stamps or compares — `refilled_at` at `subscribe`, the anchor a
`sponsor` refill measures it against — comes from `bounded_anchor_timestamp`, which also pulls the
transaction's include-by deadline in to one hour past its anchor. A prover may otherwise anchor up
to 24 hours back, and a `subscribe` anchored a full refill period in the past would start the window
there and let the first refill fire at once: two windows for one. With the bound, a window begins at
most one hour before the block that opened it, and a refill sees at least `refill_period` minus one
hour of genuine chain time. See
[`bounded_anchor_timestamp`](../../packages/contracts/contracts/libs/fpc/src/lib.nr#L24).

A `refill_period` of **0 never refills**: that rail's first allowance is its only one, and an
exhausted note fails `allowance exhausted` at any anchor. That is what makes the
`registration-broadcast` rail single-shot. See
[`refresh_subscription_note`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/notes.nr#L21)
and [first-use insertion](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L219).

Notes live in the deployed contract's storage and name their rail, so a redeployed ClaimFPC leaves
every account unsubscribed on every rail, and holding one rail's subscription says nothing about
another's. `has_subscription(user, rail_id)` distinguishes an absent note from an exhausted one,
while `get_subscription_uses(user, rail_id)` sums every note the user holds on the rail (several on
the voucher rail, §1.10) and reports zero for either case; clients must not try to subscribe again
merely because remaining uses are zero. `get_subscription_summary(user, rail_id)` also separates an
exhausted note from one the next batch refills (§1.11). See
[ClaimFPC subscription utilities](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L631).

### 1.7 Gas: the entrypoint overhead plus the gate that ran

The circuit charges its own `CLAIM_FPC_OVERHEAD_GAS` once per batch and, on `subscribe`, adds the
gas the `GateReceipt` reports. Pricing the gate from the receipt is what lets rails with
differently-priced gates share one entrypoint: a batch pays for the gate that actually ran, not the
most expensive gate the contract could run. Each gate exports its own figure as an
`#[abi(fpc_gate_gas)]` global, read back from the artifact by `claimFpcGateGas`. The NameClaim
gate's is zero — gas is metered on side effects and that gate emits none. See
[the gas globals](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L102) and
[the artifact readers](../../packages/contracts/src/claimFpcGas.ts).

### 1.8 Immutable 64-leaf sponsorable-call policy, per rail

Every non-empty call needs a six-sibling inclusion proof in a fixed depth-6, 64-leaf Poseidon2
Merkle tree whose root is held by the RAIL the batch rides. A leaf of one rail proves nothing
against another's root, which is what keeps a narrow rail narrow. Each policy leaf describes one
sponsorable private function call as `(kind, target, selector, max_fee)`. The `kind` field selects
how ClaimFPC checks the call target:

- `BY_ADDRESS` (`kind = 1`): `target` is an exact Aztec contract address. The call's address and
  function selector must match the leaf. This is used for a specific deployed contract, such as the
  configured token contract or the L2 Broadcaster.
- `BY_CLASS` (`kind = 2`): `target` is a contract class ID. The caller supplies the class ID, salted
  initialization hash, and public keys. ClaimFPC derives the contract instance address from that
  data and requires it to equal the call's address. The function selector must also match the leaf.
  This allows sponsorship of separate instances of the same class, such as paylink contracts and
  user account contracts.
- `BY_SELF` (`kind = 3`): the leaf's `target` is zero, and the call's address must be the ClaimFPC
  address. The function selector must match the leaf. It names one of ClaimFPC's own `#[only_self]`
  functions, and only a per-call policy needs one — `BY_ANY` already matches them.
- `BY_ANY` (`kind = 4`): `target` and `selector` are zero, and the leaf matches any dispatched call
  at all, ClaimFPC's own `#[only_self]` functions included. Its `max_fee` is a per-batch budget
  counted at most once. Every shipped rail carries exactly this one leaf.

What a `BY_ANY` leaf does NOT open is the entrypoints. `subscribe`, `sponsor` and `refuel` each
assert `msg_sender must be none`, and a dispatched call arrives with ClaimFPC as its sender, so
nesting an entrypoint fails there rather than at the policy — no policy can grant it.

A public call is matched by the function its calldata actually runs, which the circuit re-derives
from the calldata preimage rather than trusting the batch's selector field. The contract sums the
matched leaves' marginal fee ceilings with its fixed entrypoint overhead to cap the batch. See
[Noir policy definitions and verifier](../../packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr#L26),
[TypeScript tree builder](../../packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts#L22), and
[deployed policy construction](../../packages/tooling/l2-contracts-deployer/src/claimFpcConfig.ts#L269).

The public policy manifest is not trusted by itself: the SDK parses it, rebuilds each rail's tree,
and rejects the manifest unless every computed root matches its declared root; the on-chain
inclusion proof must then match the rail's immutable root. Cross-language and malformed-manifest
tests are in
[`claimFpcPolicy.test.ts`](../../packages/sdk/test/feePaymentMethod/claimFpcPolicy.test.ts).

### 1.9 Subscription-gated SIPA self-broadcast

ClaimFPC contains no SIPA code. A self-broadcast is a batch of plain whitelisted calls: the token's `notify_sipa_recipient`, which delivers the private `SIPA` event to the recipient, and one Broadcaster `broadcast_l1_operation_*` per funding token, each carrying that token's deploy-and-sweep L1 operation for the relayer. Both functions are permissionless (no msg_sender gate, no authwit, no nullifier), so their per-call leaves are `BY_ADDRESS` entries on the token and the Broadcaster, like the token's `transfer`, and need no class witness and no signature; the ClaimFPC entrypoint only pays. A first web receive rides `subscribe` with these calls as its dispatched batch — the account itself makes no call, since nothing in the batch needs its authorization; later broadcasts use `sponsor`. The web implementation is in [`sipaGateway.ts`](../../packages/web-wallet/src/features/deposit/sipaGateway.ts); the calls come from the sdk's [`buildSipaSweepBroadcasts`](../../packages/sdk/src/services/sipaIntents.ts) through the ordinary typed contract-call path. The wallet may show an address before this batch can be sponsored: while a registration is still reaching the rollup the `registered` rail cannot bill the account, and the address derives from the account alone, so the deposit screen hands it out and the SIPA sync loop sends the broadcast once the rail admits the account.

`notify_sipa_recipient` is a fixed private shape (the event's commitment, which aztec-nr pushes as a nullifier, and one delivery log), priced exactly (`sipaNotifyEffects`). An L1-operation broadcast enqueues a public call, so a tx carrying one pays the per-tx public overhead and every side effect at the AVM's prices. Every per-call entry therefore prices its own call's side effects at AVM rates, whatever else rides the batch, and a call that enqueues public calls also carries the public surcharge: the public overhead over the private one, AVM startup, the call's execution gas, and the AVM rates on the base's and the gate's effects (`publicCallSurcharge`). A broadcast emits nothing privately, so each committed tier (`broadcast_l1_operation_2k`, `_4k`, `_pair_2k`) is its surcharge alone, read off its measured lone broadcast (`sponsor[broadcaster.broadcast_l1_operation_2k]` and its siblings). `publish_da` runs once per TEE-op batch, so its capsule ceiling is its own entry rather than part of each spend. Entries also budget one tagging handshake (a registry note, its delivery log and an announcement log) per delivery to an address the sending wallet holds no keys for: PXE's default tagging strategy opens one for any such pair without a handshake yet. zk.money registers paylink escrows as wallet accounts, so only a transfer's recipient, a gift's recipient and a new escrow's constrained PaylinkNote count. The first-deposit shape (registration gate, notify and broadcast in one tx, `subscribe[registration,oxide_token.notify_sipa_recipient,broadcaster.broadcast_l1_operation_2k]`) must reproduce its measured row exactly from the lone broadcast's execution gas — see `firstDepositTxGas` in [`claimFpcGasModel.ts`](../../packages/sdk/src/feePaymentMethod/claimFpcGasModel.ts) and the rows `claimFpcSipaBroadcast.sandbox.test.ts` records.

No separate user signature authorizes the broadcast. Authorization comes from the policy witness and the dispatching entrypoint's gate: an existing subscription for `sponsor`, or the rail's gate for `subscribe` on the first transaction. Nothing dedups re-broadcasts of the same resolution — identical `SIPA` events are deduplicated client-side by the discovery/store layers. See [`claimFpcSipaBroadcast.sandbox.test.ts`](../../packages/sdk/test/fpc/claimFpcSipaBroadcast.sandbox.test.ts).

A SIPA broadcast consumes one use from the rail it rides, like any other sponsored batch. A deployment on the per-call shape cannot omit the notify and broadcast entries: they are built from the manifest's `l2Token` and `l2Broadcaster`, and a manifest missing them fails the deploy loudly. See [deployment-time SIPA policy construction](../../packages/tooling/l2-contracts-deployer/src/claimFpcConfig.ts#L376) and [`resolveClaimFpcPerCallPins`](../../packages/tooling/l2-contracts-deployer/src/claimFpcConfig.ts#L522).

### 1.10 Vouchers: a subscription minted by a gift

A voucher is one sponsored transaction handed from a subscriber to another address. Physically it is
a `SubscriptionNote` with one use on the `voucher` rail, owned by the recipient, and it is spent
through `sponsor` like every other note: the holder builds a batch, names the voucher rail, and pops
the note with the recipient's nullifier key. Nothing in the entrypoints tells a voucher from a
subscription.

What mints it is `gift_voucher(from, from_rail, recipient, to_rail)`, an `#[only_self]` private
function of the FPC a subscriber's batch dispatches like any other call. It pops one use from the
gifter's note on `from_rail` through the same `_consume_subscription` the entrypoints use, then
inserts the recipient's single-use note on `to_rail`. Popping the gifter's note is the whole
authorization: only the note owner's PXE can produce it, and `#[only_self]` keeps the function off
every callstack but a dispatched batch. Every shipped rail is open, so every one of them reaches it
through its `BY_ANY` leaf; a per-call policy commits a `BY_SELF` entry for it instead.

The rail a gift lands on never refills: `gift_voucher` asserts `refill_period == 0` on `to_rail`,
and the deploy refuses a gift-entered rail that refills. That guard is what the design rests on. The
voucher rail carries the open policy, so a voucher pays for whatever its holder can prove, exactly
as one of the gifter's own transactions would; with a refill it would be the registered rail without
its gate. Uses are conserved instead: a gift costs one and mints one, and several gifts to one
recipient are several notes, each one batch. A holder with two vouchers may spend one batch to hand
the other on; a holder with one cannot mint anything, since the batch itself spends it.
`get_subscription_uses` sums the notes. A batch made of the gift alone is metered as its own row
(`sponsor[claim_fpc.gift_voucher]`), and the gift's marginal is a fixed shape the model pins to it
exactly (`giftVoucherEffects` in `claimFpcGasModel.ts`).

The rail names no gate. Its `gate_selector` is `GATE_NONE`, a nonzero sentinel that is no function's
selector (the deploy checks the artifact), so the slot counts as configured and `subscribe` refuses
the rail outright, before dispatching anything. The sdk's gate kind for it is `none`, priced at
nothing.

The note is delivered under the recipient's own tag (`with_sender(recipient)`), the way a paylink
escrow tags its own note, so whoever holds the recipient's keys finds it without knowing the gifter.
The gifting PXE therefore holds the recipient's keys at gift time and names the recipient among the
send's scopes, which is the case for a paylink escrow its creator just built. That is the first
consumer: the creator's batch gifts a use to the escrow, and a link holder with no account, passkey
or registration later spends it on `claim_to_l1` with the escrow as `user`. The same note pays an L2
`claim` into a fresh account: the escrow stays the `user`, and the batch carries the recipient's own
`authorize_intents` beside the claim, since `user` only names whose note pays and the
account call is bound to nothing else. See
[`gift_voucher`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr),
[the rail spec](../../packages/tooling/l2-contracts-deployer/src/claimFpcConfig.ts#L130), and the voucher cases in
[`claimFpc/voucher.sandbox.test.ts`](../../packages/sdk/test/fpc/claimFpc/voucher.sandbox.test.ts).

### 1.11 Allowance summary

A stored zero from `get_subscription_uses` has three meanings: no subscription, an allowance spent until its refill period ends, or an allowance the next batch refills. `get_subscription_summary(user, rail_id)` returns the facts that separate them: the note count and summed uses, the uses and `refilled_at` of the note the next batch pops, the rail's `max_tx` and `refill_period`, `renews_at` (`refilled_at + refill_period`, or 0 on a rail that never refills), `spendable`, `available`, and the anchor block number and timestamp it was evaluated at. See [`summarize_subscription`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/notes.nr).

The utility runs at the PXE's anchor block, which is also the anchor of the next batch that PXE proves. `spendable` uses the same `refillable` predicate as `refresh_subscription_note`, so it is the contract's own answer for that anchor. `renews_at` is chain time (an L2 block timestamp), not wall-clock time. A client shows the wait until `renews_at`, then reads the summary again; only a new read can report that the allowance renewed. `available` counts the stored uses, plus `max_tx` when the next batch refills. The next note is the first note in the PXE's note order, which is the note `sponsor` pops. On a rail with several notes (the voucher rail), a spent note first in that order makes the next batch fail even when another note still holds a use, and the summary reports `spendable` false in that case.

The wallet reads it with the sdk's [`readClaimFpcAllowance`](../../packages/sdk/src/services/claimFpcAllowance.ts). An instance whose artifact has no summary utility is read through `has_subscription`, `get_subscription_uses` and `get_config`; there a stored zero on a refilling rail stays unknown, and the wallet shows "Renewal time unavailable" and does not block the action. Front-core derives one state per read (`not-subscribed`, `available`, `renews-on-next-action`, `exhausted`, `exhausted-renewal-unknown`, `does-not-renew`) and keeps it per account and deployment ([`sponsorship`](../../packages/front-core/src/core/sponsorship)). The web wallet shows it under Settings > Sponsored transactions, disables the send, payment-link and withdrawal confirmations only when a summary proves the next batch cannot spend a use, and explains an `allowance exhausted` refusal in those three flows and when publishing a deposit address, including a request link's ([`features/allowance`](../../packages/web-wallet/src/features/allowance)). The voucher and registration-broadcast rails refuse with the same assertion, but their one-use allowance is not the account's, so their flows keep their own error reports. The allowance counts sponsored transactions. It does not limit the value of a deposit or a transfer.

#### Deployment compatibility

The summary utility is part of the ClaimFPC artifact, so adding it changes the ClaimFPC class id and therefore its counterfactual address. The deploy derives that address from the compiled artifact and fails unless it equals the `fpcBeneficiary` Oxide publishes for `fpcBeneficiarySalt` ([`assertClaimFpcPin`](../../packages/tooling/l2-contracts-deployer/src/claimFpcPin.ts)). A testnet or mainnet deploy of this artifact therefore needs a ClaimFPC roll coordinated with Oxide: Oxide publishes a manifest entry that names the new address, the FPCFunder funds it, and the deploy lands the new instance. Sandbox generates its own manifest and needs no coordination.

After a roll, the previous instance stays in the profile's `retired` list (`carryRetiredClaimFpc`). Its subscription notes stay on it: an existing account keeps using that instance until Oxide notifies the new one for the account, as for any ClaimFPC roll (§1.4). A wallet built with the new artifact still reads older instances. The profile's artifact manifest supplies each instance's own class artifact, which has no summary utility, so those instances use the fallback read above. That requires every tier's manifest to publish the ClaimFPC class its profile names, current and retired; a class missing from the manifest makes every sponsored flow on that instance fail to load its artifact. Until the roll ships, every deployment shows the fallback.

## 2. Other sponsorship mechanisms

Email paylinks use the same voucher and registered rails for L1 withdrawal. Their `claim_to_l1` carries the zkJWT proof for the Ethereum destination and enqueues the registry's public `assert_valid` view. Its per-call budget is the direct exit's side effects plus the registry view's public surcharge, whose execution gas is read off the measured email claim; coverage is checked against separately recorded voucher and registered email exits. Email creation plus `gift_voucher` is also recorded by `test/fpc/claimFpcPaylinkExit.sandbox.test.ts`.

The default open policy and its batch caps are unchanged. Adding a selector to the optional per-call inventory does not alter an already deployed immutable policy; such a deployment needs its own configuration rollout.

### 2.1 L1 onboarding paymaster

The account-service paymaster handles Ethereum L1 ERC-4337 `PackedUserOperation`s for the
OxideAccount onboarding flow. It is not an Aztec fee-paying contract and does not share ClaimFPC
entrypoints, proofs, quotas, or policies. Production selects Pimlico's verifying
paymaster and bundler when `OXIDE_ACCOUNT_PIMLICO_API_KEY` is configured. The self-hosted
OxidePaymaster and raw-key bundler are for development, anvil, and sandbox environments only. See
[account-service configuration](../../packages/backend/account-service/src/config.ts#L1),
[paymaster selection](../../packages/backend/account-service/src/services/paymaster/paymaster_service.ts#L1),
and
[sponsored-operation allowlist](../../packages/backend/account-service/src/services/opAllowlist.ts).

### 2.2 SponsorFPC

SponsorFPC is unrestricted: its private and public fee entrypoints only set the contract as fee
payer and end setup. It has no attestation verification, NameClaim eligibility, daily counter,
Merkle call policy, or max-fee assertion. SponsorFPC is for development and sandbox use only, not
as a production fallback. See
[SponsorFPC](../../packages/contracts/contracts/fee_paying/sponsor_fpc/src/main.nr).

## 3. Verification map

| Invariant                                                                                                                                                       | Authoritative implementation                                                                                                                                                                         | Existing coverage                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ClaimFPC subscription, sponsorship, quota consumption, and refill                                                                                               | [`claim_fpc/src/main.nr`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L163), [`notes.nr`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/notes.nr)              | [`claimFpc/nameClaimRail.sandbox.test.ts`](../../packages/sdk/test/fpc/claimFpc/nameClaimRail.sandbox.test.ts), [`claimFpc/railConfig.sandbox.test.ts`](../../packages/sdk/test/fpc/claimFpc/railConfig.sandbox.test.ts)                                                                                                                       |
| Every anchor ClaimFPC stamps or compares is bounded: the tx expires one hour past it, so a subscription window cannot be backdated                              | [`bounded_anchor_timestamp`](../../packages/contracts/contracts/libs/fpc/src/lib.nr#L24)                                                                                                             | [`freshness.nr`](../../packages/contracts/contracts/libs/fpc/src/tests/freshness.nr#L23), [`claimFpc/nameClaimRail.sandbox.test.ts`](../../packages/sdk/test/fpc/claimFpc/nameClaimRail.sandbox.test.ts)                             |
| Rails are independent: own policy root, own allowance, own subscription nullifier, and a zero refill period never refills                                       | [`config.nr`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr#L62), [`notes.nr`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/notes.nr#L19)                     | [`config.nr` / `notes.nr` unit tests](../../packages/contracts/contracts/fee_paying/claim_fpc/src/notes.nr#L34), [`claimFpc/nameClaimRail.sandbox.test.ts`](../../packages/sdk/test/fpc/claimFpc/nameClaimRail.sandbox.test.ts)      |
| A gate is dispatched by the rail's configured selector and its receipt binds the subscribed address                                                             | [`main.nr`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L163), [`gate.nr`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/gate.nr#L17)                          | [`claimFpc/nameClaimRail.sandbox.test.ts`](../../packages/sdk/test/fpc/claimFpc/nameClaimRail.sandbox.test.ts), [`claimFpc/railConfig.sandbox.test.ts`](../../packages/sdk/test/fpc/claimFpc/railConfig.sandbox.test.ts)                                                                                                                       |
| A client resolves a declared rail NAME to its id, and an undeclared name fails loudly                                                                           | [`claimSponsoredCall.ts`](../../packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts#L418)                                                                                                        | [`claimFpcPolicy.test.ts`](../../packages/sdk/test/feePaymentMethod/claimFpcPolicy.test.ts), [`claimSponsorContext.test.ts`](../../packages/web-wallet/test/claimSponsorContext.test.ts) |
| ClaimFPC fixed depth-6/64-leaf policy                                                                                                                           | [`claim_fpc/src/config.nr`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr#L10), [`claimSponsoredCall.ts`](../../packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts#L22) | [`claimFpcPolicy.test.ts`](../../packages/sdk/test/feePaymentMethod/claimFpcPolicy.test.ts)                                                                                              |
| Subscription-gated SIPA self-broadcast is `BY_ADDRESS` calls to the token's `notify_sipa_recipient` and the Broadcaster's L1-operation tiers, consuming one quota use | [`claimFpcConfig.ts`](../../packages/tooling/l2-contracts-deployer/src/claimFpcConfig.ts#L376)                                                                                                                             | [`claimFpcSipaBroadcast.sandbox.test.ts`](../../packages/sdk/test/fpc/claimFpcSipaBroadcast.sandbox.test.ts)                                            |
| The `registration-broadcast` rail is bounded by its allowance, not its call set: `BY_ANY`, one use, no refill                                                   | [`claimFpcConfig.ts`](../../packages/tooling/l2-contracts-deployer/src/claimFpcConfig.ts#L130)                                                                                                                             | [`claimFpcPerCallPolicy.test.ts`](../../packages/tooling/l2-contracts-deployer/test/claimFpcPerCallPolicy.test.ts)                                                                                             |
| The open rail admits only a NamePortal message about an OxideAccount the caller's bootstrap key derives, and only with that key's signature over the L2 address | [`registration.nr`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/registration.nr#L14), [`main.nr`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L332)          | [`claimFpc/registrationRail.sandbox.test.ts`](../../packages/sdk/test/fpc/claimFpc/registrationRail.sandbox.test.ts), [`registrationMessage.test.ts`](../../packages/sdk/test/services/registrationMessage.test.ts)                        |
| A subscription survives a lost device: the witness is public L1 data and the note re-syncs from chain                                                           | [`registrationMessage.ts`](../../packages/sdk/src/services/registrationMessage.ts)                                                                                                                   | [`claimFpc/registrationRail.sandbox.test.ts`](../../packages/sdk/test/fpc/claimFpc/registrationRail.sandbox.test.ts)                                                                                                                       |
| A gift moves exactly one use: the gifter's note loses it, the recipient's single-use note gains it, and the target rail never refills                           | [`main.nr`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr)                                                                                                                     | [`claimFpc/registrationRail.sandbox.test.ts`](../../packages/sdk/test/fpc/claimFpc/registrationRail.sandbox.test.ts)                                                                                                                       |
| The voucher rail carries the open rail's own policy, never refills and is never subscribed; every open policy commits the gift leaf at the caps                 | [`claimFpcConfig.ts`](../../packages/tooling/l2-contracts-deployer/src/claimFpcConfig.ts#L130)                                                                                                                             | [`claimFpcPerCallPolicy.test.ts`](../../packages/tooling/l2-contracts-deployer/test/claimFpcPerCallPolicy.test.ts)                                                                                             |
| The allowance summary uses the entrypoints' refill predicate at the PXE's anchor; an instance without it reports renewal as unknown | [`notes.nr`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/notes.nr), [`claimFpcAllowance.ts`](../../packages/sdk/src/services/claimFpcAllowance.ts) | [`notes.nr` unit tests](../../packages/contracts/contracts/fee_paying/claim_fpc/src/notes.nr), [`claimFpcAllowance.test.ts`](../../packages/sdk/test/services/claimFpcAllowance.test.ts), [`allowanceState.test.ts`](../../packages/front-core/test/sponsorship/allowanceState.test.ts) |
