/**
 * What a ClaimFPC allowance was spent on. Every sponsored batch pops the user's AllowanceNote and,
 * on a rail that refills, writes a new one, so the notes this PXE holds, spent ones included, name
 * the txs that spent the allowance and what each left. A SIPA notification also sends the user a
 * `SIPA` event in the same tx.
 */
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import type { NotesFilter } from "@aztec-labs/pxe/client/lazy"
import { NoteStatus, type NoteDao } from "@aztec-labs/stdlib/note"
import { OxideTokenContract } from "@obsidion/contracts"

import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"

/** One AllowanceNote and the tx that wrote it. */
export interface ClaimFpcAllowanceNote {
  txHash: string
  blockNumber: number
  /** AZTEC the note holds, in base units. */
  available: bigint
  /** Seconds: when the note last became a full allowance. */
  refilledAt: bigint
}

/**
 * `user`'s AllowanceNotes on `railId`, spent and unspent. Read through `ObsidionWallet.getNotes`,
 * over the one note-preimage read `@aztec-labs/pxe` exposes; the note layout is the wallet's own
 * ClaimFPC (`rail, available, refilled_at`), and the slot comes from the artifact's storage layout.
 */
export async function readClaimFpcAllowanceNotes(
  wallet: ObsidionWallet,
  fpcAddress: AztecAddress,
  fpcArtifact: ContractArtifact,
  user: AztecAddress,
  railId: number,
): Promise<ClaimFpcAllowanceNote[]> {
  const slot = fpcArtifact.storageLayout.allowances?.slot
  if (!slot) throw new Error(`ClaimFPC artifact ${fpcArtifact.name} has no allowances storage`)
  const filter: NotesFilter = {
    contractAddress: fpcAddress,
    owner: user,
    storageSlot: slot,
    status: NoteStatus.ACTIVE_OR_NULLIFIED,
    scopes: [user],
  }
  const notes: NoteDao[] = await wallet.getNotes(filter)
  return notes.flatMap((dao) => {
    const [rail, available, refilledAt] = dao.note.items
    if (!rail || !available || !refilledAt || Number(rail.toBigInt()) !== railId) return []
    return [
      {
        txHash: dao.txHash.toString(),
        blockNumber: Number(dao.l2BlockNumber),
        available: available.toBigInt(),
        refilledAt: refilledAt.toBigInt(),
      },
    ]
  })
}

/** Txs from `fromBlock` on that sent `recipient` a `SIPA` event on `token`: its SIPA broadcasts. */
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
