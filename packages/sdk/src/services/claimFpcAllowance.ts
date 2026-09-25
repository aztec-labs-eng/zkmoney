/**
 * One ClaimFPC rail's allowance for one user: the read behind "Sponsored transactions available".
 *
 * An instance whose artifact has `get_subscription_summary` answers at the PXE's anchor block, the
 * anchor its next batch is proven against, so `spendable` is the contract's own verdict for that
 * batch and `renewsAt` is the chain time an exhausted allowance renews at. An older instance only has
 * `has_subscription`, `get_subscription_uses` and `get_config`: a stored zero there is either
 * exhausted or renewable on the next batch, and the read cannot say which.
 */
import { Contract } from "@aztec/aztec.js/contracts"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec/stdlib/abi"

import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"

export const CLAIM_FPC_SUMMARY_FUNCTION = "get_subscription_summary"

interface ClaimFpcAllowanceFacts {
  /** Whether the user holds any note on the rail. False before the first subscribe or gift. */
  subscribed: boolean
  /** Stored uses, summed over the rail's notes. */
  uses: number
  /** The allowance a subscribe or a renewal grants. */
  maxTx: number
  /** Seconds a spent allowance waits before it renews. 0: the rail never renews. */
  refillPeriod: number
}

export interface ClaimFpcAllowanceSummary extends ClaimFpcAllowanceFacts {
  source: "summary"
  /** Stored uses of the note the next batch spends. */
  nextUses: number
  /** Chain time (L2 block seconds) at which that note renews; undefined when the rail never renews. */
  renewsAt?: number
  /** Whether a batch proven at `anchor` can spend a use. */
  spendable: boolean
  /** Uses spendable from `anchor`: the stored uses, plus the renewed allowance when the next batch renews. */
  available: number
  /** The L2 block the PXE evaluated the notes at. */
  anchor: { blockNumber: number; timestamp: number }
}

export interface ClaimFpcAllowanceLegacy extends ClaimFpcAllowanceFacts {
  source: "legacy"
}

export type ClaimFpcAllowance = ClaimFpcAllowanceSummary | ClaimFpcAllowanceLegacy

export function claimFpcHasAllowanceSummary(fpcArtifact: ContractArtifact): boolean {
  return fpcArtifact.functions.some((fn) => fn.name === CLAIM_FPC_SUMMARY_FUNCTION)
}

interface SubscriptionSummaryResult {
  notes: bigint
  uses: bigint
  next_uses: bigint
  renews_at: bigint
  spendable: boolean
  available: bigint
  max_tx: bigint
  refill_period: bigint
  anchor_timestamp: bigint
  anchor_block: bigint
}

interface RailResult {
  max_tx: bigint
  refill_period: bigint
}

/**
 * `user`'s allowance on `railId` of the ClaimFPC at `fpcAddress`, from the summary utility when the
 * instance's artifact has it. `fpcArtifact` must be the instance's own artifact: a newer bundled
 * artifact names a utility the deployed class does not have.
 */
export async function readClaimFpcAllowance(
  wallet: ObsidionWallet,
  fpcAddress: AztecAddress,
  fpcArtifact: ContractArtifact,
  user: AztecAddress,
  railId: number,
): Promise<ClaimFpcAllowance> {
  const methods = Contract.at(fpcAddress, fpcArtifact, wallet).methods
  // `from: user` scopes the note view to the owner; without it every account reads as unsubscribed.
  if (claimFpcHasAllowanceSummary(fpcArtifact)) {
    const sim = await methods[CLAIM_FPC_SUMMARY_FUNCTION]!(user, railId).simulate({ from: user })
    return fromSummary(sim.result as SubscriptionSummaryResult)
  }
  const [subscribed, uses, config] = await Promise.all([
    methods.has_subscription!(user, railId).simulate({ from: user }),
    methods.get_subscription_uses!(user, railId).simulate({ from: user }),
    methods.get_config!().simulate({ from: user }),
  ])
  const rail = (config.result as { rails: RailResult[] }).rails[railId]
  if (!rail) throw new Error(`ClaimFPC at ${fpcAddress.toString()} has no rail ${railId}`)
  return {
    source: "legacy",
    subscribed: Boolean(subscribed.result),
    uses: Number(uses.result),
    maxTx: Number(rail.max_tx),
    refillPeriod: Number(rail.refill_period),
  }
}

function fromSummary(result: SubscriptionSummaryResult): ClaimFpcAllowanceSummary {
  const renewsAt = Number(result.renews_at)
  return {
    source: "summary",
    subscribed: Number(result.notes) > 0,
    uses: Number(result.uses),
    maxTx: Number(result.max_tx),
    refillPeriod: Number(result.refill_period),
    nextUses: Number(result.next_uses),
    ...(renewsAt > 0 ? { renewsAt } : {}),
    spendable: Boolean(result.spendable),
    available: Number(result.available),
    anchor: {
      blockNumber: Number(result.anchor_block),
      timestamp: Number(result.anchor_timestamp),
    },
  }
}
