---
title: ClaimFPC Open Sponsorship
---

# ClaimFPC Open Sponsorship

**Status: implemented on this branch (`fpc-open-sponsorship`) as a POLICY KIND with the whitelist
path kept whole — the mechanism, the gas inventory, and the deploy-time switch all stay; only the
CONFIG this deploy commits is open. No new account entrypoint: batches keep the `authorize_intents`
shape, so no account-class change was needed.**

## What changed

Sponsorship is OPEN as a CONFIG. The 64-leaf Poseidon2 policy tree (`WhitelistEntry`,
`PolicyMerkleProof`, `ClassWitness`, the root in the immutable config, the published
`policyManifest`) stays in-circuit, and a fourth entry kind joins `KIND_BY_ADDRESS` /
`KIND_BY_CLASS` / `KIND_BY_SELF`: `KIND_BY_ANY` (`target` and `selector` zero) matches ANY
dispatched private call EXCEPT one into the FPC itself, and its `max_fee` is a PER-BATCH budget the
circuit counts AT MOST ONCE however many calls match through it (`add_entry_budget`, `config.nr`,
with nargo tests for both counting rules).

The SHIPPED policy is a single `ByAny` entry, so any private, non-FPC call an eligible user batches
is dispatchable, and a batch's fee cap is flat: the entrypoint's own overhead
(`CLAIM_FPC_OVERHEAD_GAS`, priced at the config's fee-per-gas) plus the `ByAny` budget once. That
budget is derived, not hand-set — the shared `CLAIM_FPC_MAX_BATCH_{DA,L2}_GAS` constants
(`@obsidion/core`) priced at the deployer's fee-per-gas knob — and a sponsored tx under such a
policy declares exactly those constants as its gas limits, so the in-circuit assert reduces to
comparing the tx's fee-per-gas against the config's.

Kept, deliberately: everything the per-call whitelist needs.

- **The switch.** `CLAIM_FPC_POLICY_MODE` (`packages/backend/src/claimFpcConfig.ts`) is `"open"`
  today; at `"per-call"` the same builder commits `buildClaimFpcPerCallEntries` — one entry per
  sponsorable (address|class, selector), each budgeted from the gas inventory — and `deploy.ts`
  resolves the oxide addresses those entries name. Nothing in the contract changes.
- **The gas inventory.** The measured whole-tx table (`CLAIM_FPC_GAS_TABLE`), the side-effect model
  (`claimFpcGasModel.ts`), the derivation with its model-vs-measured cross-checks
  (`deriveClaimFpcGasBudgets`), and the recorder that regenerates the table from real sends
  (`CLAIMFPC_GAS_REPORT=1` over the sdk `test/fpc/` suites) all stay, and stay exercised: every fpc
  suite still records its shapes, and `claimFpcGasInventory.test.ts` still runs the full derivation.
- **The client's two regimes.** `claimFpcSponsoredFee(policy, calls)` declares the flat caps when
  the manifest carries a `ByAny` entry and the per-call inventory when it does not
  (`claimFpcPolicySponsorsAnyCall`), so a wallet is correct under either deployment with no release.
  Sponsored-call construction matches a specific entry when the policy commits one, else the `ByAny`
  entry.
- **The e2e coverage.** `claimFpc.test.ts` keeps a per-call-policy FPC beside the open one: its
  committed calls dispatch with the inventory declared as limits, and an uncommitted call is
  refused.

The caps are now measurement-backed rather than asserted in prose: `claimFpcGasInventory.test.ts`
proves they dominate every measured shape AND every per-call inventory sum, so a re-measurement that
outgrows them fails in CI instead of in a sponsored send.

Unchanged: NameClaim eligibility (domain-owner EIP-712 signature + bootstrap-key L2 binding), the
`SubscriptionNote` + `max_daily_tx` + refill window, the one-shot immutable `configure`, `refuel`,
and user-asset protection via authwits — batches keep today's shape (`authorize_intents` + the
operation calls).

## Why open, and why keep the rest

The whitelist never protected funds. Fee juice is non-transferable, so dispatch cannot move the
FPC's balance anywhere; user assets are gated by the user's own authwits, which the whitelist never
touched. What the whitelist bounded was metered waste per sponsored tx — and one flat per-batch
budget bounds the same thing without coupling the FPC to the product:

- **Capability coupling.** Adding a sponsorable flow (a new paylink method, a new account class, a
  third-party app) meant a whitelist entry, a budget, and — because the config is immutable — a
  redeploy that moved the deterministic address and had to be re-shared with oxide. The `ByAny`
  entry decouples product surface from FPC deployments, which is what makes experiments with other
  apps possible at all.
- **Deployment coupling.** Address-bound entries (the oxide token, the SIPA broadcaster) made an
  oxide deployment roll invalidate a live FPC. The `ByAny` entry names neither, so a roll no longer
  touches the sponsorship surface (eligibility constants remain deployment-coupled).
- **The gas treadmill, priced honestly.** Per-call budgets need a measurement and a model per
  flavor. Under the open policy that work is off the critical path — nothing blocks on a
  re-measurement — but it is still the only evidence that the flat caps cover real flows, so it
  stays in tree, in CI, and regenerable.

Keeping the mechanism costs one 6-level Merkle inclusion proof per call — cheap next to the batch's
secp256k1 verifies — and buys reversibility: per-call ceilings come back by flipping one constant.

## The exposure, quantified

An eligible user can burn at most `max_daily_tx × (overhead + ByAny budget)` of the FPC's fee juice
per refill window — waste, not theft. Eligibility itself is the scarce resource (one subscription
per claimed L1 name per rollup version), and the FPC self-limits by its funding: an unfunded FPC is
inert. The caps ship at `da 16_000 / l2 2_000_000`, roughly 2× the most expensive measured product
flow, so real flows fit with headroom while a griefer's per-tx burn stays the same order as
legitimate use.

## Public calls

Sponsorship covers PUBLIC legs, under either policy shape. The FPC enqueues them with the calldata
hash the batch carries (`FunctionCall.args_hash` IS the calldata hash when `is_public`) and the
preimage rides the payload's hashed args, so the PXE resolves the call as usual.

What needed care is WHICH function a public leg runs. A public call is dispatched by calldata hash,
and the target's `public_dispatch` reads the function from the calldata's FIRST FIELD, so
`function_selector` is decorative: a caller could name a whitelisted selector and dispatch calldata
that runs something else through it. The FPC therefore matches the BOUND selector (`bound_selector`,
`config.nr`) — `function_selector` for a private call, `calldata[0]` for a public one — and binds
the calldata to the hash being dispatched:

- the caller supplies the preimage per call slot (`MAX_PUBLIC_CALLDATA_FIELDS` = 16, zero-padded,
  with its true length), which the sdk builds from the same `FunctionCall` it hashes;
- the circuit asserts
  `poseidon2_hash_subarray([DOM_SEP__PUBLIC_CALLDATA, ...calldata], len + 1) == args_hash`. That
  subarray form equals `hash_calldata_array` for the same preimage — a nargo test pins it — so the
  assert is exactly "this preimage is the call being dispatched".

Substituting a preimage changes the hash, and the hash is what executes; nargo tests cover both the
selector substitution and shortening the declared length to fish for a collision. Note the shape of
the fix: a hash preimage cannot be checked one field at a time, so the circuit holds the whole
calldata — which is why 16 fields is a real bound, and why private args (hash only) are unaffected.

Consequences worth stating: a committed `ByAddress` / `ByClass` entry now sponsors a public function
as precisely as a private one, and a `BySelf` entry is still the only way to reach the FPC's own
code (`ByAny` excludes the FPC as a target, public or private). Gas: a public leg reprices the tx
into the PUBLIC metering regime (`PUBLIC_TX_L2_GAS_OVERHEAD` 540k against the private 440k, plus 20k
AVM startup per enqueued call and roughly double the per-side-effect rates). That lands inside the
shipped caps — the measured paylink claims already enqueue three public views at ~970k L2 — and an
AVM-heavy leg runs out of gas rather than overspending the FPC. A per-call policy that commits a
public entry owes it a measured budget like any other flavor.

## Non-self, precisely

Dispatched calls run with `msg_sender == the FPC`, which would satisfy `#[only_self]` on the FPC's
own functions. The `ByAny` kind therefore matches only calls whose target is NOT the FPC itself — no
batch can reach `_configure` or re-enter an entrypoint through it. A future policy that wants to
sponsor a call back into the FPC commits an explicit `BySelf` leaf for that selector.

## Mixing the kinds

A policy may carry both a `ByAny` entry and specific ones — no shipped mode builds such a mix, and
one rule applies if one ever does: every specific entry must budget at least the priced caps.
Clients declare the caps for every batch under an open policy, and the matcher prefers specific
entries, so a tighter specific entry would produce batches that cannot declare a fitting limit
(noted on `claimFpcDeclaredGas`). Tight per-call ceilings are the per-call mode's job.

## The account entrypoint that was NOT added

An earlier sketch of this design paired the open FPC with a new account entrypoint that would
validate and execute the batch account-side. It is not needed: the existing `authorize_intents` /
`entrypoint_setup_intents_only` calls already carry the user's one signature over the batch's intent
hashes, and every asset-moving call consumes those authwits. Batches keep that shape, so the account
class is untouched and no account redeploy or migration rides this change.
