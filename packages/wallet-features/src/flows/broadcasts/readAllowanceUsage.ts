import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { readClaimFpcSubscriptionNotes } from "@obsidion/sdk"
import {
  allowanceUsage,
  currentAllowanceNotes,
  type AllowanceRead,
  type AllowanceUsage,
  type ClaimSponsorDeps,
} from "@obsidion/front-core/headless"
import { broadcastTxHashes } from "./slotExecutor"

export interface AllowanceUsageReads {
  readClaimFpcSubscriptionNotes: typeof readClaimFpcSubscriptionNotes
  broadcastTxHashes: typeof broadcastTxHashes
}

const READS: AllowanceUsageReads = { readClaimFpcSubscriptionNotes, broadcastTxHashes }

export async function readAllowanceUsage(
  deps: ClaimSponsorDeps & { session: Parameters<typeof broadcastTxHashes>[0] },
  read: AllowanceRead,
  reads: AllowanceUsageReads = READS,
): Promise<AllowanceUsage | undefined> {
  const user = deps.account.getAddress()
  const fpcAddress = AztecAddress.fromStringUnsafe(read.fpcAddress)
  const fpcArtifact = await deps.contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.claimFpc,
    fpcAddress,
  )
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
