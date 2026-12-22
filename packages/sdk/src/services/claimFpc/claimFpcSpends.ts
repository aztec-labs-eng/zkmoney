import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import type { NotesFilter } from "@aztec-labs/pxe/client/lazy"
import { NoteStatus, type NoteDao } from "@aztec-labs/stdlib/note"
import { OxideTokenContract } from "@obsidion/contracts"

import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"

export interface ClaimFpcSubscriptionNote {
  txHash: string
  blockNumber: number
  uses: number
  refilledAt: bigint
}

export async function readClaimFpcSubscriptionNotes(
  wallet: ObsidionWallet,
  fpcAddress: AztecAddress,
  fpcArtifact: ContractArtifact,
  user: AztecAddress,
  railId: number,
): Promise<ClaimFpcSubscriptionNote[]> {
  const slot = fpcArtifact.storageLayout.subscriptions?.slot
  if (!slot) throw new Error(`ClaimFPC artifact ${fpcArtifact.name} has no subscriptions storage`)
  const filter: NotesFilter = {
    contractAddress: fpcAddress,
    owner: user,
    storageSlot: slot,
    status: NoteStatus.ACTIVE_OR_NULLIFIED,
    scopes: [user],
  }
  const notes: NoteDao[] = await wallet.getNotes(filter)
  return notes.flatMap((dao) => {
    const [rail, uses, refilledAt] = dao.note.items
    if (!rail || !uses || !refilledAt || Number(rail.toBigInt()) !== railId) return []
    return [
      {
        txHash: dao.txHash.toString(),
        blockNumber: Number(dao.l2BlockNumber),
        uses: Number(uses.toBigInt()),
        refilledAt: refilledAt.toBigInt(),
      },
    ]
  })
}

export async function readSipaBroadcastTxHashes(
  wallet: ObsidionWallet,
  token: AztecAddress,
  recipient: AztecAddress,
  fromBlock: number,
): Promise<Set<string>> {
  const events = await wallet.getPrivateEvents(OxideTokenContract.events.SIPA, {
    contractAddress: token,
    fromBlock: BlockNumber(fromBlock),
    scopes: [recipient],
  })
  return new Set(events.map(({ metadata }) => metadata.txHash.toString()))
}
