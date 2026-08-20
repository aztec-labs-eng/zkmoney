---
title: ClaimFPC Open Sponsorship
---

# ClaimFPC Open Sponsorship

**Status: implemented on this branch (`fpc-open-sponsorship`), without the new account entrypoint —
batches keep the `authorize_intents` shape, so no account-class change was needed.**

## What changed

The ClaimFPC's per-call whitelist (the 64-leaf Poseidon2 policy tree: `WhitelistEntry`,
`PolicyMerkleProof`, `ClassWitness`, per-entry `max_fee` budgets, the published `policyManifest`) is
gone. Sponsorship is OPEN: any private, non-self call an eligible user batches is dispatchable. The
spend brake is flat — two new immutable config knobs, `max_batch_da_gas` / `max_batch_l2_gas`,
asserted in private against the tx's DECLARED gas (`gas_limits + teardown_gas_limits`, per
dimension), alongside the existing `max_fee_per_{da,l2}_gas` ceilings on the declared fee-per-gas. A
batch's worst case is caps × ceilings.

Unchanged: NameClaim eligibility (domain-owner EIP-712 signature + bootstrap-key L2 binding), the
`SubscriptionNote` + `max_daily_tx` + refill window, the one-shot immutable `configure`, `refuel`,
and user-asset protection via authwits — batches keep today's shape (`authorize_intents` + the
operation calls).

## Why

The whitelist never protected funds. Fee juice is non-transferable, so dispatch cannot move the
FPC's balance anywhere; user assets are gated by the user's own authwits, which the whitelist never
touched. What the whitelist bounded was metered waste per sponsored tx — and the flat caps bound the
same thing with none of the machinery:

- **The gas-model treadmill.** Every sponsorable flavor needed a measured whole-tx entry
  (`CLAIM_FPC_GAS_TABLE`), a side-effect model (`claimFpcGasModel.ts`), a derivation with
  model-vs-measured cross-checks (`deriveClaimFpcGasBudgets`), and a recorder to regenerate it all
  (`CLAIMFPC_GAS_REPORT=1`). Any aztec bump, contract change, or new flavor meant re-measuring
  against a fresh sandbox and re-deriving — a real, recurring cost for a bound the caps state in two
  numbers.
- **Capability coupling.** Adding a sponsorable product flow (a new paylink method, a new account
  class) meant a whitelist entry, a budget, and — because the config is immutable — a redeploy that
  moved the deterministic address and required re-sharing it with oxide. Open sponsorship decouples
  product surface from FPC deployments entirely.
- **In-circuit cost.** Per call: a 6-level Merkle inclusion proof plus (for class-bound targets) a
  CREATE2-style address derivation. The open model replaces all of it with two range checks and a
  non-self address comparison.
- **Deployment coupling.** Address-bound entries (the oxide token, the SIPA broadcaster) made an
  oxide deployment roll invalidate a live FPC. The open config names neither, so a roll no longer
  touches the sponsorship surface (eligibility constants remain deployment-coupled).

## The exposure, quantified

An eligible user can burn at most `max_daily_tx × (caps × ceilings)` of the FPC's fee juice per
refill window — waste, not theft. Eligibility itself is the scarce resource (one subscription per
claimed L1 name per rollup version), and the FPC self-limits by its funding: an unfunded FPC is
inert. The caps ship at `da 16_000 / l2 2_000_000` (`CLAIM_FPC_MAX_BATCH_{DA,L2}_GAS`,
`@obsidion/core`), roughly 2× the most expensive measured real product flow, so real flows fit with
headroom while a griefer's per-tx burn stays the same order as legitimate use.

## Non-self, precisely

Dispatched calls run with `msg_sender == the FPC`, which would satisfy `#[only_self]` on the FPC's
own functions. The entrypoint preamble therefore rejects any batched call whose target is the FPC
itself — no batch can reach `_configure` or re-enter an entrypoint — preserving the existing
`only_self` semantics without a whitelist.

## The account entrypoint that was NOT added

An earlier sketch of this design paired the open FPC with a new account entrypoint that would
validate and execute the batch account-side. It is not needed: the existing `authorize_intents` /
`entrypoint_setup_intents_only` calls already carry the user's one signature over the batch's intent
hashes, and every asset-moving call consumes those authwits. Batches keep that shape, so the account
class is untouched and no account redeploy or migration rides this change.
