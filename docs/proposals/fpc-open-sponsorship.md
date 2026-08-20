---
title: ClaimFPC Open Sponsorship
---

# ClaimFPC Open Sponsorship

**Status: implemented on this branch (`fpc-open-sponsorship`) as a POLICY KIND — the whitelist mechanism stays, the shipped policy opens it — and without the new account entrypoint: batches keep the `authorize_intents` shape, so no account-class change was needed.**

## What changed

Sponsorship is OPEN, but the policy MECHANISM is preserved. The 64-leaf Poseidon2 policy tree (`WhitelistEntry`, `PolicyMerkleProof`, `ClassWitness`, the root in the immutable config, the published `policyManifest`) stays in-circuit, and a new entry kind joins `BY_ADDRESS` / `BY_CLASS` / `BY_SELF`: `KIND_OPEN_BATCH` (`target` and `selector` zero) matches ANY dispatched private call EXCEPT one into the FPC itself, and its `max_fee` is a PER-BATCH budget counted AT MOST ONCE however many calls match through it. The SHIPPED policy is a single OPEN entry, so any private, non-FPC call an eligible user batches is dispatchable, and a batch's fee cap is flat: the entrypoint's own overhead (`CLAIM_FPC_OVERHEAD_GAS`, priced at the config's fee-per-gas) plus the OPEN budget once (plus any specific entries' marginal fees, none committed today). The deploy derives that budget rather than hand-setting it — the shared `CLAIM_FPC_MAX_BATCH_{DA,L2}_GAS` constants (`@obsidion/core`) priced at the deployer's fee-per-gas knob — and a sponsored tx declares exactly those constants as its gas limits (`claimFpcSponsoredFee`, sdk), so the in-circuit assert reduces to comparing the tx's fee-per-gas against the config's.

Deleted: the per-flavor gas machinery the per-call budgets required — the measured whole-tx table (`CLAIM_FPC_GAS_TABLE`), the side-effect model (`claimFpcGasModel.ts`), the budget derivation with model-vs-measured cross-checks (`deriveClaimFpcGasBudgets`), and the recorder that regenerated them (`CLAIMFPC_GAS_REPORT=1`). Client-side, sponsored-call construction no longer selects per-flavor entries: it matches a specific entry when the policy commits one, else the OPEN entry, and declares the flat caps.

Unchanged: NameClaim eligibility (domain-owner EIP-712 signature + bootstrap-key L2 binding), the `SubscriptionNote` + `max_daily_tx` + refill window, the one-shot immutable `configure`, `refuel`, and user-asset protection via authwits — batches keep today's shape (`authorize_intents` + the operation calls).

## Why

The whitelist never protected funds. Fee juice is non-transferable, so dispatch cannot move the FPC's balance anywhere; user assets are gated by the user's own authwits, which the whitelist never touched. What the whitelist bounded was metered waste per sponsored tx — and one flat per-batch budget bounds the same thing with none of the per-call machinery:

- **The gas-model treadmill.** Every sponsorable flavor needed a measured whole-tx entry, a side-effect model, a derivation with model-vs-measured cross-checks, and a recorder to regenerate it all. Any aztec bump, contract change, or new flavor meant re-measuring against a fresh sandbox and re-deriving — a real, recurring cost for a bound the OPEN budget states in one number.
- **Capability coupling.** Adding a sponsorable product flow (a new paylink method, a new account class) meant a whitelist entry, a budget, and — because the config is immutable — a redeploy that moved the deterministic address and required re-sharing it with oxide. The OPEN entry decouples product surface from FPC deployments entirely.
- **Deployment coupling.** Address-bound entries (the oxide token, the SIPA broadcaster) made an oxide deployment roll invalidate a live FPC. The OPEN entry names neither, so a roll no longer touches the sponsorship surface (eligibility constants remain deployment-coupled).

Keeping the mechanism instead of deleting it costs one 6-level Merkle inclusion proof per call — cheap next to the batch's secp256k1 verifies — and buys reversibility: a future deploy that wants per-call ceilings back commits `BY_ADDRESS` / `BY_CLASS` / `BY_SELF` leaves in its manifest and nothing in the contract changes.

## The exposure, quantified

An eligible user can burn at most `max_daily_tx × (overhead + OPEN budget)` of the FPC's fee juice per refill window — waste, not theft. Eligibility itself is the scarce resource (one subscription per claimed L1 name per rollup version), and the FPC self-limits by its funding: an unfunded FPC is inert. The caps behind the budget ship at `da 16_000 / l2 2_000_000` (`CLAIM_FPC_MAX_BATCH_{DA,L2}_GAS`, `@obsidion/core`), roughly 2× the most expensive measured real product flow, so real flows fit with headroom while a griefer's per-tx burn stays the same order as legitimate use.

## Non-self, precisely

Dispatched calls run with `msg_sender == the FPC`, which would satisfy `#[only_self]` on the FPC's own functions. The OPEN kind therefore matches only calls whose target is NOT the FPC itself — no batch can reach `_configure` or re-enter an entrypoint through it. A future policy that wants to sponsor a call back into the FPC commits an explicit `BY_SELF` leaf for that selector.

## The account entrypoint that was NOT added

An earlier sketch of this design paired the open FPC with a new account entrypoint that would validate and execute the batch account-side. It is not needed: the existing `authorize_intents` / `entrypoint_setup_intents_only` calls already carry the user's one signature over the batch's intent hashes, and every asset-moving call consumes those authwits. Batches keep that shape, so the account class is untouched and no account redeploy or migration rides this change.
