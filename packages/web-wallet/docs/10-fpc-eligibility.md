---
title: FPC subscription eligibility from the NameClaim
---

# FPC subscription eligibility from the NameClaim

> **Status (2026-07-20): IMPLEMENTED.** Contract at
> `packages/contracts/contracts/fee_paying/claim_fpc/`, SDK payload builders in
> `packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts`, sandbox e2e green at
> `packages/sdk/test/fpc/claimFpc.test.ts` (synthetic domain-owner/bootstrap identity — the fixture
> `test/utils/claimFpcFixture.ts` reproduces the L1 bytes: OZ clone-with-immutable-args CREATE2,
> EIP-712 `NameClaim` digest, raw-keccak binding signature). One deliberate divergence from the text
> below: **config is deploy-time immutable, not delayed-mutable** — one `PublicImmutable<Config>` holds the L1/SIPA/limit values plus a 64-leaf Poseidon2 policy root, while the public canonical policy manifest is published beside the registry address and callers supply six-sibling inclusion witnesses. There are no admin setters at all; policy/limit/key changes mean deploying (and funding) a new FPC. Storing one root instead of eight four-field entries removes the constructor public-data writes that exceeded Aztec's transaction write ceiling. The FPC knows nothing about accounts: onboarding rides the batch as a client-built, `ByClass`-whitelisted call to the account class's no-payload setup constructor `entrypoint_setup_intents_only` (initializes + enables the key + authorizes the batch, executes NOTHING); `authorize_intents` rides the same way for follow-up txs. Only the no-exec setup variant is whitelisted — the payload-executing `entrypoint_setup_with_intent` never is, closing the smuggled-payload griefing vector — and the policy thereby selects which account classes may onboard. Per-day/per-user limits mirror ObsidionFPC's `sponsor_zk`; ClaimFPC's own rate limit is the SubscriptionNote itself (`{uses, refilled_at}`, refilling to `max_daily_tx` after `refill_period`). The spike's `sign_up`/`subscribe`/`sponsor` + `SlotNote` surface has been REMOVED from ObsidionFPC. `ByClass` is proven e2e with sponsored direct-paylink creation and claiming; both explicitly bind the funding sender or payout recipient. Remaining: the WASM proving benchmark (U3) and testnet deployment.

**Design (Grego, 2026-07-15).** Fee sponsorship eligibility derives from the **unchanged**
domain-owner `NameClaim` plus a signature by the user's own **bootstrap key**, which provably
CREATE2-derives the claimed `OxideAccount`. The only authority-signed artifact in the system remains
the identity attestation — nobody ever signs a payment authorization — and the whole eligibility
witness is reconstructible from **first principles (the master secret) plus public L1 data**, so it
survives rollup-version migrations with no stored data.

> **Hosting (decided 2026-07-15): FPC-as-tx-entrypoint on a separate contract — callstack control is
> not negotiable.** A nested-fee-entrypoint alternative (account as tx entrypoint, count-based rate
> limit, no whitelist) was considered and **rejected**: a nested FPC cannot see or constrain what
> the transaction executes, so one claim would buy N sponsored _arbitrary_ transactions — the exact
> griefing the top-of-stack + whitelist design (and originally App Attest) exists to prevent. The
> eligibility check (§1, steps 2–4 of §2) is topology-independent; its host is the separate
> `ClaimFPC` below.

## 1. Trust chain

1. **domainOwner signs the standard `NameClaim{nameHash, userAddress, nonce, deadline}`** —
   byte-identical to today. Zero backend changes; works retroactively for every claim already
   issued. The authority attests `(name, L1 account)` and nothing else, ever.
2. **The user's bootstrap key signs the L2 binding:**
   `binding_sig = k256_sign(keccak256("OBSIDION_L2_BINDING_V1" ‖ l2Address))`. Domain separation is
   mandatory — the bootstrap key also authorizes L1 UserOps until the r1 key is installed and must
   never sign unstructured bytes. The signature is a private circuit witness; it never appears on
   any chain.
3. **The FPC circuit** ties them: the claimed `OxideAccount` is
   `CREATE2(factory, salt 0, keccak(clone_initcode(implementation, bootstrap_addr)))` — an ERC-1167
   clone with the bootstrap address as immutable arg (`OxideAccountFactory.sol:29, 34-35`, same
   shape as the SIPA offline mirror) — so a valid bootstrap signature proves the caller controls the
   claimed account, and therefore that the L1↔L2 binding is authorized by the claim-holder. The
   binding need not be _true_ (see §5), only authorized.

## 2. Contract shape (decided 2026-07-15: a **separate FPC**, not new ObsidionFPC entrypoints)

The subscription/sponsorship surface lives in its own contract (working name **`ClaimFPC`**),
keeping the FPC-as-tx-entrypoint model (callstack control is the griefing defense — not
negotiable). Why separate: `ObsidionFPC`'s deployed App-Attest surface stays untouched (mobile's
artifact pristine; the spike's `subscribe`/`sponsor` code moves out); the new contract's
fee-juice balance **is** the campaign budget — capped by funding, with no admin surface; it rides the class-migration event alone; one-flow audit surface. The deploy pipeline's
`FPCManager` already operates a fleet of FPCs.

### Whitelist: typed entries, because the sponsored flows demand both kinds

`Config` is deploy-time immutable in one `PublicImmutable` (WithHash-backed, one historical proof per private read; no admin setters) and holds a single policy root rather than the entries themselves. The policy is a fixed 64-leaf, depth-6 Poseidon2 tree. A leaf commits `[kind, target, selector, max_fee]` under domain separator `1239`; zero padding leaves use the canonical empty entry; internal `[left, right]` nodes use separator `1240`. The canonical manifest is public address-registry metadata. Each non-empty call supplies its committed entry, a `leaf_index < 64`, and six bottom-up siblings; ClaimFPC reconstructs the root before applying `ByAddress(address, selector)` / `ByClass(class_id, selector)` / `BySelf(selector)` semantics and using the committed `max_fee`. `ByClass` is what makes per-link escrow contracts and fresh account instances whitelistable: the sponsor call also carries the existing class witness `{class_id, salted_initialization_hash, public_keys}` and proves
`target == AztecAddress::compute_from_class_id(...)` — poseidon-based, cheap, in protocol types
(`aztec_address.nr:157`; in-repo precedent: `recover_account` computes addresses in-circuit).
Load-bearing either way: the claim binds no call surface, so without the whitelist an eligible user
could have arbitrary calls sponsored.

### Multi-call dispatch, because no sponsored flow is a single call

`subscribe_with_name_claim` / `sponsor` take `calls: [FunctionCall; MAX_SPONSORED_CALLS]`, matching class witnesses, and matching policy witnesses (zero-address-padded, dispatched like `AppPayload::execute_calls`); **every** non-empty call must prove membership of a semantically matching policy entry. Single-call dispatch (aztec-kit's shape) cannot express any of our flows —
see §3.

### `subscribe_with_name_claim`

```noir
fn subscribe_with_name_claim(
    calls: [FunctionCall; MAX_SPONSORED_CALLS],
    class_witnesses: [ClassWitness; MAX_SPONSORED_CALLS],
    policy_witnesses: [PolicyMerkleProof; MAX_SPONSORED_CALLS],
    intent_hashes: [Field; INTENT_HASHES_LEN],
    user: AztecAddress,                                  // the L2 account to subscribe
    name_hash: Field, nonce: Field, deadline: u64,       // claim fields (public on L1)
    claim_sig: [u8; 64], domain_owner_pubkey: ([u8; 32], [u8; 32]),
    bootstrap_pubkey: ([u8; 32], [u8; 32]), binding_sig: [u8; 64],
)
```

1. Top-of-stack assert; every non-empty call checked against its policy proof and entry semantics (class entries additionally use `compute_from_class_id` over their class witness).
2. `bootstrap_addr = keccak(bootstrap_pubkey)[12..]` → CREATE2-derive `oxide_account` (§1.3).
   `factory` / `implementation` / clone prefix are `Config` constants.
3. Reconstruct the EIP-712 digest over `NameClaim{name_hash, oxide_account, nonce, deadline}`
   (typehash + Registry domain separator precomputed in `Config`) and verify `claim_sig` against the
   domain owner's full pubkey, pinned directly in `Config` — the circuit verifies rather than
   recovers, so no per-call pubkey witness exists; the deploy audit checks keccak(pubkey)[12..] ==
   `Registry.domainOwner`.
4. Verify `binding_sig` over `keccak("OBSIDION_L2_BINDING_V1" ‖ user)` against `bootstrap_pubkey`
   (k256; in-repo precedent in `alpha_account_test`).
5. **Nullifier = `poseidon2_with_separator([oxide_account], DOM_SEP__CLAIM_SUBSCRIPTION)`** — **one
   subscription per claimed account** (per rollup version). Keyed on the _account_, not the L2
   address (a leaked bootstrap key must not mint unlimited subscriptions across fresh L2 addresses)
   and not the digest (claim retries differ only in `deadline` and would multiply subscriptions).
   Per-config subscriptions (aztec-kit's multi-app model) are deliberately dropped: the product is
   "N free txs for claiming your tag", so one `SubscriptionNote{uses, refilled_at}` with the
   whitelist as a per-call gate. Exposure per user: `max_daily_tx × max_fee` per refill window (no
   lifetime cap; the funding is the kill switch).
6. **`deadline` is signed data only — never enforced.** Load-bearing for migration recovery (§4):
   after a rollup-version migration every claim's deadline is long expired; L2 replay is bounded by
   the nullifier, which is fresh per rollup version.
7. Mint the `SubscriptionNote` for `user`; fee-cap, `set_as_fee_payer` + `end_setup`; **call
   `user.authorize_intents(intent_hashes)`** when the batch is non-empty
   ([04 §4](./04-account-authwit.md#2-authorize_intents--batch-authorization-without-the-account-entrypoint));
   then dispatch the calls.

`sponsor(calls, class_witnesses, policy_witnesses, intent_hashes, user)` pops the user's note (uses−1, self-race only —
a user's own parallel sponsored txs contend; client-serialized, with N-one-use-notes as the upgrade
if needed), same whitelist loop, same `authorize_intents` composition. In-circuit claim cost: 2 k256
verifies + ~5-6 keccaks, once per user — benchmark on the Spike C hardware matrix.

## 3. Flow coverage (the three sponsored surfaces)

| Flow                                      | Call batch                                                  | Whitelist entries                                                                     | Notes                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **L2→L2 transfer** (oxide token)          | `[transfer, publish_da]`                                    | token address + both selectors (`ByAddress`)                                          | `buildTeeOperation` appends TEE signature capsules **and the closing `publish_da` call** — dropping it loses the fresh note, hence multi-call dispatch. Capsules are PXE-side, entrypoint-agnostic. Authwit: `from = user`, `msg_sender = FPC` → `verify_private_authwit` → the `authorize_intents` batch note. |
| **Withdraw** (`exitToL1PrivateSponsored`) | `[authorize_intents, reset, withdraw, publish_da]`          | token address + `withdraw` selector (`ByAddress`) + account class (`ByClass`)         | `withdraw` is `#[authorize_once("from", "authwit_nonce")]`: the user authorizes `{caller: FPC, action: withdraw}` as an intent (one passkey signature); the fresh nonce keeps repeat identical exits from colliding on the authwit nullifier. A foreign `from` without the authwit reverts.                     |
| **Paylink create**                        | `[deployer.deploy, constructor, fund-transfer, publish_da]` | canonical instance deployer (`ByAddress`) + paylink class (`ByClass`) + token entries | Deployment sponsorship = whitelisting the protocol deployer + the class-checked constructor.                                                                                                                                                                                                                    |
| **Paylink claim**                         | `[escrow.claim, …]`                                         | paylink class (`ByClass`)                                                             | Per-link escrow addresses are unknowable in advance — class-id whitelisting is the enabler; class ids already pinned in `@obsidion/core` `CONTRACT_CLASS_IDS`.                                                                                                                                                  |
| **Account setup** (first tx)              | `[account setup call, …]`                                   | account class (`ByClass`)                                                             | Falls out of class-whitelisting for free: a fresh account's address is unknowable, its class isn't.                                                                                                                                                                                                             |

## 4. Recoverability: first principles + public L1, no stored data

Requirement: after a rollup-version migration (L2 state, notes, and nullifiers do not carry over), a
user holding only their passkey must re-subscribe with nothing stored. The witness set decomposes
exactly that way:

| Witness                          | Recovered from                                                                   |
| -------------------------------- | -------------------------------------------------------------------------------- |
| master secret → MSK, L2 address  | passkey PRF (the existing recovery root)                                         |
| bootstrap key → `oxide_account`  | derived from the master secret                                                   |
| handle → `name_hash`             | X login (the handle is re-obtainable; tag strings are deliberately not on-chain) |
| `nonce`, `deadline`, `claim_sig` | **public L1** — see the Registry event below                                     |
| `binding_sig`                    | re-signed fresh with the re-derived bootstrap key                                |

The claim artifacts are the only part not derivable from the secret — they are issued once and must
be readable back from L1. Today they _are_ recoverable, awkwardly: locate the account's `UserSignup`
event → fetch the tx → decode the `DomainAuth` out of `userSignup` calldata (fragile if claims ever
route through wrappers/multicalls).

**Registry ask (oxide — decided to pursue):** emit the claim artifacts as an event at claim time,
e.g.
`NameClaimConsumed(address indexed userAddress, bytes32 nameHash, uint256 nonce, uint256 deadline, bytes signature)`
from `_consumeDomainAuth`. Additive — no typehash change, no semantic change — and it makes recovery
a single indexed `eth_getLogs` query. Until it lands, the calldata-decode path is the fallback.

**Why a signature witness rather than an L1→L2 message** (considered and rejected): an L1→L2 message
is consumed once on a specific rollup version — after a migration it is spent or stranded in the old
version's inbox, so re-subscription would need a new L1 transaction per user per migration (a
re-emission function on the Registry, plus gas). The signature verifies on every rollup version
forever, with re-subscription bounded by the per-version nullifier. For a system that must survive
migrations from first principles, the signature is the _end-state_ design, not the interim one.

## 5. Analysis

- **Race-free:** no shared notes or counters; the nullifier is per-(account, config).
- **Backend delta: none.** The domain signer, request shape, and ledger are untouched.
- **Authority scope: unchanged.** The L1↔L2 binding is attested by the user's own key, and the FPC
  only needs it _authorized_, not true:
  - Leaked bootstrap secret → thief redirects that user's sponsorship to another L2 address:
    accepted; blast radius = the victim's allowance (a leaked bootstrap key is already an
    onboarding-level compromise).
  - User deliberately binds a different L2 account: their allowance, our whitelisted functions.
  - **EOA claims** (the Registry only checks `msg.sender`, so an EOA can register a name): fail the
    CREATE2 derivation → no sponsorship, by design.
- **Privacy:** the claim tuple is already public L1 calldata (the proposed event republishes, it
  doesn't reveal), and `User.l2Address` is public Registry state (`Registry.sol:334, 339-341`); the
  subscription nullifier reveals only activation timing; `binding_sig` never leaves the client.
- **Rename-immune:** renames issue new DomainAuths but the nullifier keys on
  `(oxide_account, config_id)`.
- **Coupling:** `Config` pins the Registry EIP-712 domain and the account-factory CREATE2
  parameters; both roll with oxide deployments under the existing manifest-drift discipline
  (DESIGN.md §2.6). A `NameClaim` typehash/struct change was considered and rejected — it forces a
  Registry redeploy (migration event for naming + SIPA derivation); the event is additive.

## 6. Sequencing

- The Registry event ask goes to oxide now; it gates nothing (calldata-decode is the interim
  recovery path) but should land before the first rollup-version migration after launch.
- No backend work is on the critical path.
