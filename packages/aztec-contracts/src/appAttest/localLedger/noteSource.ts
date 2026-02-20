import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { NoteDao } from "@aztec/stdlib/note"
import { NoteStatus } from "@aztec/stdlib/note"
import type { PXE } from "@aztec/pxe/server"

import { NoteLiveness, type NoteFacts } from "./types.js"

// ---------------------------------------------------------------------------
// Interface
// ---------------------------------------------------------------------------

export interface NoteSource {
  getNotes(filter: {
    token: AztecAddress
    scope: AztecAddress
  }): Promise<NoteFacts[]>
}

// ---------------------------------------------------------------------------
// PXE adapter (production)
// ---------------------------------------------------------------------------

function decodeObsidionTransferNote(dao: NoteDao): {
  amount: bigint
  receiptId: string
} {
  const items = dao.note.items
  if (items.length < 2) {
    throw new Error(
      `ObsidionTransferNote expected ≥2 items, got ${items.length} (index=${dao.index})`,
    )
  }
  return {
    amount: items[0]!.toBigInt(),
    receiptId: items[1]!.toString(),
  }
}

/**
 * Adapts a live PXE instance into a `NoteSource`.
 *
 * Queries with `ACTIVE_OR_NULLIFIED` so the local ledger can detect when
 * previously-annotated notes have been spent.
 */
export class PxeNoteSource implements NoteSource {
  constructor(
    private readonly pxe: PXE,
    private readonly storageSlot?: import("@aztec/aztec.js/fields").Fr,
  ) {}

  async getNotes(filter: {
    token: AztecAddress
    scope: AztecAddress
  }): Promise<NoteFacts[]> {
    const activeNotes = await this.pxe.getNotes({
      contractAddress: filter.token,
      scopes: [filter.scope],
      status: NoteStatus.ACTIVE,
      ...(this.storageSlot ? { storageSlot: this.storageSlot } : {}),
    })

    const nullifiedNotes = await this.pxe.getNotes({
      contractAddress: filter.token,
      scopes: [filter.scope],
      status: NoteStatus.ACTIVE_OR_NULLIFIED,
      ...(this.storageSlot ? { storageSlot: this.storageSlot } : {}),
    })

    const activeIndexes = new Set(activeNotes.map((n) => n.index))

    const seen = new Set<bigint>()
    const results: NoteFacts[] = []

    for (const dao of nullifiedNotes) {
      if (seen.has(dao.index)) continue
      seen.add(dao.index)

      const { amount, receiptId } = decodeObsidionTransferNote(dao)
      results.push({
        noteIndex: dao.index,
        noteHashInner: dao.noteHash.toString(),
        amount,
        receiptId,
        l2BlockNumber: dao.l2BlockNumber,
        status: activeIndexes.has(dao.index) ? NoteLiveness.Active : NoteLiveness.Nullified,
      })
    }

    return results
  }
}

// ---------------------------------------------------------------------------
// Fake (tests)
// ---------------------------------------------------------------------------

export class FakeNoteSource implements NoteSource {
  private notes: NoteFacts[] = []

  addNote(note: NoteFacts): void {
    const existing = this.notes.findIndex(
      (n) => n.noteIndex === note.noteIndex,
    )
    if (existing >= 0) {
      this.notes[existing] = note
    } else {
      this.notes.push(note)
    }
  }

  nullifyNote(noteIndex: bigint): void {
    const note = this.notes.find((n) => n.noteIndex === noteIndex)
    if (note) note.status = NoteLiveness.Nullified
  }

  removeNote(noteIndex: bigint): void {
    this.notes = this.notes.filter((n) => n.noteIndex !== noteIndex)
  }

  async getNotes(): Promise<NoteFacts[]> {
    return [...this.notes]
  }
}
