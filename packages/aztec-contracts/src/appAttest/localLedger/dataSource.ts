// import type { AztecAddress } from "@aztec/stdlib/aztec-address"
// import type { NoteDao } from "@aztec/stdlib/note"
// import { NoteStatus } from "@aztec/stdlib/note"
// import type { PXE } from "@aztec/pxe/server"
// import { Fr } from "@aztec/foundation/curves/bn254"
// import { BlockNumber } from "@aztec/foundation/branded-types"
// import { createPublicClient, http, parseAbiItem, type Chain, type PublicClient } from "viem"

// import { ObsidionTokenContract } from "../../artifacts/ObsidionToken.js"
// import {
//   decodeReceiptFromFields,
//   decodeSenderChangeFromFields,
//   isSentinelSenderChangeEvent,
//   type DecodedReceiptEvent,
//   type DecodedSenderChangeEvent,
// } from "./receiptCrypto.js"
// import { NoteLiveness, type NoteFacts, type L1DepositEvent } from "./types.js"

// // // ---------------------------------------------------------------------------
// // // Interface
// // // ---------------------------------------------------------------------------

// export interface NoteLogSource {
//   getNotes(filter: { token: AztecAddress; scope: AztecAddress }): Promise<NoteFacts[]>

//   getNoteByHash?(
//     noteHashInner: string,
//     filter: { token: AztecAddress; scope: AztecAddress },
//   ): Promise<NoteFacts | undefined>

//   getSenderChangeEvents?(opts: {
//     contractAddress: AztecAddress
//     fromBlock: number
//     toBlock: number
//     scopes: AztecAddress[]
//   }): Promise<
//     Array<{ decoded: DecodedSenderChangeEvent; meta: { txHash: string; l2BlockNumber: number } }>
//   >
// }

// // // ---------------------------------------------------------------------------
// // // PXE adapter (production)
// // // ---------------------------------------------------------------------------

// function decodeUintNote(dao: NoteDao): {
//   amount: bigint
// } {
//   const items = dao.note.items
//   if (items.length < 1) {
//     throw new Error(`UintNote expected ≥1 items, got ${items.length} (index=${dao.index})`)
//   }
//   return {
//     amount: items[0]!.toBigInt(),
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

//       const { amount } = decodeUintNote(dao)
//       results.push({
//         noteIndex: dao.index,
//         noteHashInner: dao.noteHash.toString(),
//         amount,
//         l2BlockNumber: dao.l2BlockNumber,
//         status: activeIndexes.has(dao.index) ? NoteLiveness.Active : NoteLiveness.Nullified,
//         txHash: dao.txHash.toString(),
//         noteRandomness: dao.randomness.toString(),
//         siloedNullifier: dao.siloedNullifier.toString(),
//       })
//     }

//     return results
//   }

//   async getNoteByHash(
//     noteHashInner: string,
//     filter: { token: AztecAddress; scope: AztecAddress },
//   ): Promise<NoteFacts | undefined> {
//     const notes = await this.getNotes(filter)
//     return notes.find((n) => n.noteHashInner === noteHashInner)
//   }

//   /**
//    * Fetch and decode the single `ReceiptEvent` matching `noteHashInner`.
//    *
//    * Returns `undefined` when no matching event is found in the given range.
//    */
//   async getReceiptEvent(opts: {
//     noteHashInner: Fr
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
//       if (decoded.noteHashInner.equals(opts.noteHashInner)) {
//         return decoded
//       }
//     }
//     return undefined
//   }

//   /**
//    * Fetch and decode all `SenderChangeEvent`s in the given block range,
//    * encrypted to the sender (scoped addresses).
//    *
//    * Each result includes the decoded event and the PXE event metadata
//    * (`txHash`, `l2BlockNumber`, `l2BlockHash`).
//    */
//   async getSenderChangeEvents(opts: {
//     contractAddress: AztecAddress
//     fromBlock: number
//     toBlock: number
//     scopes: AztecAddress[]
//   }): Promise<
//     Array<{ decoded: DecodedSenderChangeEvent; meta: { txHash: string; l2BlockNumber: number } }>
//   > {
//     const { eventSelector } = ObsidionTokenContract.events.SenderChangeEvent
//     const events = await this.pxe.getPrivateEvents(eventSelector, {
//       contractAddress: opts.contractAddress,
//       fromBlock: BlockNumber(opts.fromBlock),
//       toBlock: BlockNumber(opts.toBlock),
//       scopes: opts.scopes,
//     })

//     return events
//       .map((e) => ({
//         decoded: decodeSenderChangeFromFields(e.packedEvent),
//         meta: {
//           txHash: e.txHash.toString(),
//           l2BlockNumber: e.l2BlockNumber,
//         },
//       }))
//       .filter((e) => !isSentinelSenderChangeEvent(e.decoded))
//   }
// }

// // ---------------------------------------------------------------------------
// // L1 data source
// // ---------------------------------------------------------------------------

// const DEPOSIT_TO_AZTEC_PRIVATE_EVENT = parseAbiItem(
//   "event DepositToAztecPrivate(uint256 amount, bytes32 secretHashForL2MessageConsumption, bytes32 key, uint256 index)",
// )

// /**
//  * Wraps a viem `PublicClient` for L1 queries.
//  *
//  * Exposes `getBlockNumber` and `getPrivateDepositEvents` for scanning
//  * L1 `DepositToAztecPrivate` events from a TokenPortal contract.
//  */
// export class L1DataSource {
//   private readonly client: PublicClient

//   constructor(rpcUrl: string, chain: Chain) {
//     this.client = createPublicClient({ chain, transport: http(rpcUrl) })
//   }

//   async getBlockNumber(): Promise<bigint> {
//     return this.client.getBlockNumber()
//   }

//   /**
//    * Scan L1 for `DepositToAztecPrivate` events emitted by a TokenPortal.
//    *
//    * Each event carries `(amount, secretHashForL2MessageConsumption, key, index)`
//    * where `(key, index)` is a globally unique identifier for the L1→L2 message.
//    */
//   async getPrivateDepositEvents(opts: {
//     portalAddress: `0x${string}`
//     fromBlock?: bigint
//     toBlock?: bigint
//   }): Promise<L1DepositEvent[]> {
//     const logs = await this.client.getLogs({
//       address: opts.portalAddress,
//       event: DEPOSIT_TO_AZTEC_PRIVATE_EVENT,
//       fromBlock: opts.fromBlock ?? 0n,
//       toBlock: opts.toBlock ?? "latest",
//     })

//     return logs.map((log) => ({
//       amount: log.args.amount!,
//       secretHashForL2MessageConsumption: log.args.secretHashForL2MessageConsumption!,
//       messageKey: log.args.key!,
//       messageLeafIndex: log.args.index!,
//       l1BlockNumber: log.blockNumber,
//       l1TxHash: log.transactionHash,
//     }))
//   }
// }

// // // ---------------------------------------------------------------------------
// // // Fake (tests)
// // // ---------------------------------------------------------------------------

// export class FakeDataSource implements NoteLogSource {
//   private notes: NoteFacts[] = []
//   private senderChangeEvents: Array<{
//     decoded: DecodedSenderChangeEvent
//     meta: { txHash: string; l2BlockNumber: number }
//   }> = []

//   addNote(note: NoteFacts): void {
//     const existing = this.notes.findIndex((n) => n.noteIndex === note.noteIndex)
//     if (existing >= 0) {
//       this.notes[existing] = note
//     } else {
//       this.notes.push(note)
//     }
//   }

//   addSenderChangeEvent(event: {
//     decoded: DecodedSenderChangeEvent
//     meta: { txHash: string; l2BlockNumber: number }
//   }): void {
//     this.senderChangeEvents.push(event)
//   }

//   async getSenderChangeEvents(): Promise<
//     Array<{ decoded: DecodedSenderChangeEvent; meta: { txHash: string; l2BlockNumber: number } }>
//   > {
//     return [...this.senderChangeEvents]
//   }

//   nullifyNote(noteIndex: bigint): void {
//     const note = this.notes.find((n) => n.noteIndex === noteIndex)
//     if (note) note.status = NoteLiveness.Nullified
//   }

//   removeNote(noteIndex: bigint): void {
//     this.notes = this.notes.filter((n) => n.noteIndex !== noteIndex)
//   }

//   /** Simulate PXE un-nullifying a note (reorg reverted its spend). */
//   reactivateNote(noteIndex: bigint): void {
//     const note = this.notes.find((n) => n.noteIndex === noteIndex)
//     if (note) note.status = NoteLiveness.Active
//   }

//   /** Simulate a note reappearing at a new tree index after reorg re-inclusion. */
//   reappearNoteAtNewIndex(oldIndex: bigint, newIndex: bigint, newBlockNumber?: number): void {
//     const note = this.notes.find((n) => n.noteIndex === oldIndex)
//     if (note) {
//       note.noteIndex = newIndex
//       if (newBlockNumber !== undefined) note.l2BlockNumber = newBlockNumber
//     }
//   }

//   /**
//    * Simulate PXE's `rollbackNotesAndNullifiers(blockNumber)`:
//    * - Delete active notes created after `blockNumber`.
//    * - Un-nullify notes whose nullification block would be > blockNumber
//    *   (simplified: just reactivate all nullified notes created ≤ blockNumber).
//    */
//   simulateReorg(blockNumber: number): void {
//     this.notes = this.notes.filter((n) => {
//       if (n.status === NoteLiveness.Active && n.l2BlockNumber > blockNumber) {
//         return false
//       }
//       return true
//     })
//     for (const note of this.notes) {
//       if (note.status === NoteLiveness.Nullified && note.l2BlockNumber <= blockNumber) {
//         note.status = NoteLiveness.Active
//       }
//     }
//   }

//   async getNotes(): Promise<NoteFacts[]> {
//     return [...this.notes]
//   }

//   async getNoteByHash(noteHashInner: string): Promise<NoteFacts | undefined> {
//     return this.notes.find((n) => n.noteHashInner === noteHashInner)
//   }
// }
