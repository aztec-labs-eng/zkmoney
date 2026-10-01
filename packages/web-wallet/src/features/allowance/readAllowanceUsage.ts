/**
 * What spent the account's current sponsored allowance: its own batches or deposit-address
 * broadcasts. A failed read returns undefined, so the count still shows without the split.
 */
import { readClaimFpcSubscriptionNotes, type ClaimSponsorContext } from "@obsidion/sdk"
import { allowanceUsage, currentAllowanceNotes, type AllowanceUsage } from "@obsidion/front-core"
import type { ClaimSponsorDeps } from "../onboarding/claimSponsorship"
import { getSipaDepositGateway } from "../deposit/sipaGateway"

export async function readAllowanceUsage(
  deps: ClaimSponsorDeps,
  sponsor: ClaimSponsorContext,
  maxTx: number,
): Promise<AllowanceUsage | undefined> {
  try {
    const user = deps.account.getAddress()
    const notes = await readClaimFpcSubscriptionNotes(
      deps.wallet,
      sponsor.fpcAddress,
      sponsor.fpcArtifact,
      user,
      sponsor.railId,
    )
    const current = currentAllowanceNotes(notes)
    if (current.length === 0) return undefined
    const fromBlock = Math.min(...current.map((note) => note.blockNumber))
    const broadcasts = await getSipaDepositGateway().broadcastTxHashes(deps.wallet, user, fromBlock)
    return allowanceUsage(current, maxTx, broadcasts)
  } catch (error) {
    console.warn("[allowance] usage split unavailable:", error)
    return undefined
  }
}
