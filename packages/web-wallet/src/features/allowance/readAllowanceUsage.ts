/**
 * What spent the account's current sponsored allowance: its own batches or deposit-address
 * broadcasts. Undefined while the account holds no allowance note; a failed read throws.
 */
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { readClaimFpcSubscriptionNotes } from "@obsidion/sdk"
import {
  allowanceUsage,
  currentAllowanceNotes,
  type AllowanceRead,
  type AllowanceUsage,
  type Session,
  type ClaimSponsorDeps,
} from "@obsidion/front-core"
import { broadcastTxHashes } from "@obsidion/wallet-features/engine/broadcasts/slotExecutor"

/** The chain reads the split makes, which its tests replace. */
export interface AllowanceUsageReads {
  /** The payer's allowance notes on the rail. */
  readClaimFpcSubscriptionNotes: typeof readClaimFpcSubscriptionNotes
  /** The deposit-address broadcasts an account sent from a block on. */
  broadcastTxHashes: typeof broadcastTxHashes
}

const READS: AllowanceUsageReads = { readClaimFpcSubscriptionNotes, broadcastTxHashes }

/** The split of `read`'s allowance, on the instance and rail that read used. */
export async function readAllowanceUsage(
  deps: ClaimSponsorDeps & { session: Pick<Session, "sipaDiscovery" | "page"> },
  read: AllowanceRead,
  reads: AllowanceUsageReads = READS,
): Promise<AllowanceUsage | undefined> {
  const user = deps.account.getAddress()
  const fpcAddress = AztecAddress.fromStringUnsafe(read.fpcAddress)
  const fpcArtifact = await deps.contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.claimFpc,
    fpcAddress,
  )
  // The notes are the payer's; the broadcasts that spent them are the payer's own before a
  // rotation and the acting account's after it.
  const payer = AztecAddress.fromStringUnsafe(read.payer)
  const notes = await reads.readClaimFpcSubscriptionNotes(
    deps.wallet,
    fpcAddress,
    fpcArtifact,
    payer,
    read.railId,
  )
  const current = currentAllowanceNotes(notes)
  if (current.length === 0) return undefined
  const fromBlock = Math.min(...current.map((note) => note.blockNumber))
  const broadcasts = new Set<string>()
  for (const account of payer.equals(user) ? [user] : [payer, user]) {
    for (const hash of await reads.broadcastTxHashes(
      deps.session,
      deps.wallet,
      account,
      fromBlock,
    )) {
      broadcasts.add(hash)
    }
  }
  return allowanceUsage(current, read.allowance.maxTx, broadcasts)
}
