// import type { AztecAddress } from "@aztec/stdlib/aztec-address"
// import type { NoteDao } from "@aztec/stdlib/note"
// import { NoteStatus } from "@aztec/stdlib/note"
// import type { PXE } from "@aztec/pxe/server"
// import { Fr } from "@aztec/foundation/curves/bn254"
// import { BlockNumber } from "@aztec/foundation/branded-types"

// import { ObsidionTokenContract } from "../../artifacts/ObsidionToken.js"
// import { decodeReceiptFromFields, type DecodedReceiptEvent } from "./receiptCrypto.js"
// import { NoteLiveness, type NoteFacts } from "./types.js"

// // ---------------------------------------------------------------------------
// // Interface
// // ---------------------------------------------------------------------------

// export interface NoteLogSource {
//   getNotes(filter: { token: AztecAddress; scope: AztecAddress }): Promise<NoteFacts[]>
// }

// // ---------------------------------------------------------------------------
// // PXE adapter (production)
// // ---------------------------------------------------------------------------

// function decodeObsidionTransferNote(dao: NoteDao): {
//   amount: bigint
//   receiptId: string
// } {
//   const items = dao.note.items
//   if (items.length < 2) {
//     throw new Error(
//       `ObsidionTransferNote expected ≥2 items, got ${items.length} (index=${dao.index})`,
//     )
//   }
//   return {
//     amount: items[0]!.toBigInt(),
//     receiptId: items[1]!.toString(),
//   }
// }

// /**
//  * Adapts a live PXE instance into a `NoteLogSource` and provides utility
//  * methods for fetching receipt events.
//  *
//  * Queries with `ACTIVE_OR_NULLIFIED` so the local ledger can detect when
//  * previously-annotated notes have been spent.
//  */
// export class PxeDataSource implements NoteLogSource {
//   constructor(private readonly pxe: PXE, private readonly storageSlot?: Fr) {}

//   // TODO: Need to uodate our PXE
//   async getNotes(filter: { token: AztecAddress; scope: AztecAddress }): Promise<NoteFacts[]> {
//     const activeNotes = await this.pxe.getNotes({
//       contractAddress: filter.token,
//       scopes: [filter.scope],
//       status: NoteStatus.ACTIVE,
//       ...(this.storageSlot ? { storageSlot: this.storageSlot } : {}),
//     })

//     const nullifiedNotes = await this.pxe.getNotes({
//       contractAddress: filter.token,
//       scopes: [filter.scope],
//       status: NoteStatus.ACTIVE_OR_NULLIFIED,
//       ...(this.storageSlot ? { storageSlot: this.storageSlot } : {}),
//     })

//     const activeIndexes = new Set(activeNotes.map((n) => n.index))

//     const seen = new Set<bigint>()
//     const results: NoteFacts[] = []

//     for (const dao of nullifiedNotes) {
//       if (seen.has(dao.index)) continue
//       seen.add(dao.index)

//       const { amount, receiptId } = decodeObsidionTransferNote(dao)
//       results.push({
//         noteIndex: dao.index,
//         noteHashInner: dao.noteHash.toString(),
//         amount,
//         receiptId,
//         l2BlockNumber: dao.l2BlockNumber,
//         status: activeIndexes.has(dao.index) ? NoteLiveness.Active : NoteLiveness.Nullified,
//       })
//     }

//     return results
//   }

//   /**
//    * Fetch and decode the single `ReceiptEvent` matching `receiptId`.
//    *
//    * Returns `undefined` when no matching event is found in the given range.
//    */
//   async getReceiptEvent(opts: {
//     receiptId: Fr
//     contractAddress: AztecAddress
//     fromBlock: number
//     toBlock: number
//     scopes: AztecAddress[]
//   }): Promise<DecodedReceiptEvent | undefined> {
//     const { eventSelector } = ObsidionTokenContract.events.ReceiptEvent
//     const events = await this.pxe.getPrivateEvents(eventSelector, {
//       contractAddress: opts.contractAddress,
//       fromBlock: BlockNumber(opts.fromBlock),
//       toBlock: BlockNumber(opts.toBlock),
//       scopes: opts.scopes,
//     })

//     for (const e of events) {
//       const decoded = decodeReceiptFromFields(e.packedEvent)
//       if (decoded.receiptId.equals(opts.receiptId)) {
//         return decoded
//       }
//     }
//     return undefined
//   }
// }

// // ---------------------------------------------------------------------------
// // Fake (tests)
// // ---------------------------------------------------------------------------

// export class FakeDataSource implements NoteLogSource {
//   private notes: NoteFacts[] = []

//   addNote(note: NoteFacts): void {
//     const existing = this.notes.findIndex((n) => n.noteIndex === note.noteIndex)
//     if (existing >= 0) {
//       this.notes[existing] = note
//     } else {
//       this.notes.push(note)
//     }
//   }

//   nullifyNote(noteIndex: bigint): void {
//     const note = this.notes.find((n) => n.noteIndex === noteIndex)
//     if (note) note.status = NoteLiveness.Nullified
//   }

//   removeNote(noteIndex: bigint): void {
//     this.notes = this.notes.filter((n) => n.noteIndex !== noteIndex)
//   }

//   async getNotes(): Promise<NoteFacts[]> {
//     return [...this.notes]
//   }
// }
