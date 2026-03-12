import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { NoteDao } from "@aztec/stdlib/note"
import { NoteStatus } from "@aztec/stdlib/note"
/** Minimal subset of the PXE-internal NoteStore used by this adapter. */
interface NoteStore {
  getNotes(filter: Record<string, unknown>, jobId: string): Promise<NoteDao[]>
}


import type { PXE } from "@aztec/pxe/client/lazy"
import { Fr } from "@aztec/foundation/curves/bn254"
import { BlockNumber } from "@aztec/foundation/branded-types"
import { createPublicClient, http, parseAbiItem, type Chain, type PublicClient } from "viem"

import { ObsidionTokenContract } from "../artifacts/index.js"
import {
  decodeRecipientEventFromFields,
  decodeSenderEventFromFields,
  isSentinelSenderEvent,
  type DecodedRecipientEvent,
  type DecodedSenderEvent,
} from "./receiptCrypto.js"
import { NoteLiveness, type NoteFacts, type L1DepositEvent } from "./types.js"

// // ---------------------------------------------------------------------------
// // Interface
// // ---------------------------------------------------------------------------

export interface NoteLogSource {
  getNotes(filter: { token: AztecAddress; scope: AztecAddress }): Promise<NoteFacts[]>

  getNoteByHash?(
    noteHashInner: string,
    filter: { token: AztecAddress; scope: AztecAddress },
  ): Promise<NoteFacts | undefined>

  /** Latest L2 block number known to the source. */
  getBlockNumber?(): Promise<number>

  getRecipientEvent?(opts: {
    noteHashInner: Fr
    contractAddress: AztecAddress
    fromBlock: number
    toBlock: number
    scopes: AztecAddress[]
  }): Promise<DecodedRecipientEvent | undefined>

  /** Fetch all RecipientEvents in a block range (single PXE query). */
  getRecipientEvents?(opts: {
    contractAddress: AztecAddress
    fromBlock: number
    toBlock: number
    scopes: AztecAddress[]
  }): Promise<DecodedRecipientEvent[]>

  getSenderEvents?(opts: {
    contractAddress: AztecAddress
    fromBlock: number
    toBlock: number
    scopes: AztecAddress[]
  }): Promise<
    Array<{ decoded: DecodedSenderEvent; meta: { txHash: string; l2BlockNumber: number } }>
  >
}

// // ---------------------------------------------------------------------------
// // PXE adapter (production)
// // ---------------------------------------------------------------------------

function decodeUintNote(dao: NoteDao): {
  amount: bigint
} {
  const items = dao.note.items
  if (items.length < 1) {
    throw new Error(
      `UintNote expected ≥1 items, got ${
        items.length
      } (nullifier=${dao.siloedNullifier.toString()})`,
    )
  }
  return {
    amount: items[0]!.toBigInt(),
  }
}

/** Synthetic job ID for read-only NoteStore queries from appAttest. */
const ATTEST_READ_JOB_ID = "__attest_read__"

/**
 * Adapts a live PXE instance (with its NoteStore) into a `NoteLogSource` and
 * provides utility methods for fetching receipt events.
 *
 * In v4 the public `PXE.getNotes()` API was removed. We access the NoteStore
 * directly instead (made public on the PXE class for this purpose).
 */
export class PxeDataSource implements NoteLogSource {
  constructor(
    private readonly pxe: PXE,
    private readonly noteStore: NoteStore,
    private readonly storageSlot?: Fr,
  ) {}

  async getNotes(filter: { token: AztecAddress; scope: AztecAddress }): Promise<NoteFacts[]> {
    // Ensure PXE has discovered notes from on-chain logs before querying.
    // In v4, note discovery only runs via sync_state before contract function executions,
    // so direct NoteStore reads would miss recently created notes without this.
    await this.pxe.syncContractNotes(filter.token, [filter.scope])

    const activeNotes = await this.noteStore.getNotes(
      {
        contractAddress: filter.token,
        scopes: [filter.scope],
        status: NoteStatus.ACTIVE,
        ...(this.storageSlot ? { storageSlot: this.storageSlot } : {}),
      },
      ATTEST_READ_JOB_ID,
    )

    const allNotes = await this.noteStore.getNotes(
      {
        contractAddress: filter.token,
        scopes: [filter.scope],
        status: NoteStatus.ACTIVE_OR_NULLIFIED,
        ...(this.storageSlot ? { storageSlot: this.storageSlot } : {}),
      },
      ATTEST_READ_JOB_ID,
    )

    const activeNullifiers = new Set(activeNotes.map((n: NoteDao) => n.siloedNullifier.toString()))

    const seen = new Set<string>()
    const results: NoteFacts[] = []

    for (const dao of allNotes) {
      const nullifierKey = dao.siloedNullifier.toString()
      if (seen.has(nullifierKey)) continue
      seen.add(nullifierKey)

      const { amount } = decodeUintNote(dao)
      results.push({
        noteHashInner: dao.noteHash.toString(),
        amount,
        l2BlockNumber: dao.l2BlockNumber,
        status: activeNullifiers.has(nullifierKey) ? NoteLiveness.Active : NoteLiveness.Nullified,
        txHash: dao.txHash.toString(),
        noteRandomness: dao.randomness.toString(),
        siloedNullifier: nullifierKey,
      })
    }

    return results
  }

  async getNoteByHash(
    noteHashInner: string,
    filter: { token: AztecAddress; scope: AztecAddress },
  ): Promise<NoteFacts | undefined> {
    const notes = await this.getNotes(filter)
    return notes.find((n) => n.noteHashInner === noteHashInner)
  }

  /**
   * Fetch and decode the single `RecipientEvent` matching `noteHashInner`.
   *
   * Returns `undefined` when no matching event is found in the given range.
   */
  async getRecipientEvent(opts: {
    noteHashInner: Fr
    contractAddress: AztecAddress
    fromBlock: number
    toBlock: number
    scopes: AztecAddress[]
  }): Promise<DecodedRecipientEvent | undefined> {
    const { eventSelector } = ObsidionTokenContract.events.RecipientEvent
    const events = await this.pxe.getPrivateEvents(eventSelector, {
      contractAddress: opts.contractAddress,
      fromBlock: BlockNumber(opts.fromBlock),
      toBlock: BlockNumber(opts.toBlock),
      scopes: opts.scopes,
    })

    for (const e of events) {
      const decoded = decodeRecipientEventFromFields(e.packedEvent)
      if (decoded.noteHashInner.equals(opts.noteHashInner)) {
        return decoded
      }
    }
    return undefined
  }

  /**
   * Fetch and decode ALL `RecipientEvent`s in the given block range.
   * Single PXE query — use this for bulk matching instead of per-note getRecipientEvent.
   */
  async getRecipientEvents(opts: {
    contractAddress: AztecAddress
    fromBlock: number
    toBlock: number
    scopes: AztecAddress[]
  }): Promise<DecodedRecipientEvent[]> {
    const { eventSelector } = ObsidionTokenContract.events.RecipientEvent
    const events = await this.pxe.getPrivateEvents(eventSelector, {
      contractAddress: opts.contractAddress,
      fromBlock: BlockNumber(opts.fromBlock),
      toBlock: BlockNumber(opts.toBlock),
      scopes: opts.scopes,
    })

    return events.map((e) => decodeRecipientEventFromFields(e.packedEvent))
  }

  /** @deprecated Use getRecipientEvent instead */
  async getReceiptEvent(opts: {
    noteHashInner: Fr
    contractAddress: AztecAddress
    fromBlock: number
    toBlock: number
    scopes: AztecAddress[]
  }): Promise<DecodedRecipientEvent | undefined> {
    return this.getRecipientEvent(opts)
  }

  /**
   * Fetch and decode all `SenderEvent`s in the given block range,
   * encrypted to the sender (scoped addresses).
   *
   * Each result includes the decoded event and the PXE event metadata
   * (`txHash`, `l2BlockNumber`, `l2BlockHash`).
   */
  async getSenderEvents(opts: {
    contractAddress: AztecAddress
    fromBlock: number
    toBlock: number
    scopes: AztecAddress[]
  }): Promise<
    Array<{ decoded: DecodedSenderEvent; meta: { txHash: string; l2BlockNumber: number } }>
  > {
    const { eventSelector } = ObsidionTokenContract.events.SenderEvent
    const events = await this.pxe.getPrivateEvents(eventSelector, {
      contractAddress: opts.contractAddress,
      fromBlock: BlockNumber(opts.fromBlock),
      toBlock: BlockNumber(opts.toBlock),
      scopes: opts.scopes,
    })

    return events
      .map((e) => ({
        decoded: decodeSenderEventFromFields(e.packedEvent),
        meta: {
          txHash: e.txHash.toString(),
          l2BlockNumber: e.l2BlockNumber,
        },
      }))
      .filter((e) => !isSentinelSenderEvent(e.decoded))
  }

  /** @deprecated Use getSenderEvents instead */
  async getSenderChangeEvents(opts: {
    contractAddress: AztecAddress
    fromBlock: number
    toBlock: number
    scopes: AztecAddress[]
  }) {
    return this.getSenderEvents(opts)
  }

  async getBlockNumber(): Promise<number> {
    const header = await this.pxe.getSyncedBlockHeader()
    return header.getBlockNumber()
  }
}

// ---------------------------------------------------------------------------
// L1 data source
// ---------------------------------------------------------------------------

const DEPOSIT_TO_AZTEC_PRIVATE_EVENT = parseAbiItem(
  "event DepositToAztecPrivate(uint256 amount, bytes32 secretHashForL2MessageConsumption, bytes32 key, uint256 index)",
)

/**
 * Wraps a viem `PublicClient` for L1 queries.
 *
 * Exposes `getBlockNumber` and `getPrivateDepositEvents` for scanning
 * L1 `DepositToAztecPrivate` events from a TokenPortal contract.
 */
export class L1DataSource {
  private readonly client: PublicClient

  constructor(rpcUrl: string, chain: Chain) {
    this.client = createPublicClient({ chain, transport: http(rpcUrl) })
  }

  async getBlockNumber(): Promise<bigint> {
    return this.client.getBlockNumber()
  }

  /**
   * Scan L1 for `DepositToAztecPrivate` events emitted by a TokenPortal.
   *
   * Each event carries `(amount, secretHashForL2MessageConsumption, key, index)`
   * where `(key, index)` is a globally unique identifier for the L1→L2 message.
   */
  async getPrivateDepositEvents(opts: {
    portalAddress: `0x${string}`
    fromBlock?: bigint
    toBlock?: bigint
  }): Promise<L1DepositEvent[]> {
    const logs = await this.client.getLogs({
      address: opts.portalAddress,
      event: DEPOSIT_TO_AZTEC_PRIVATE_EVENT,
      fromBlock: opts.fromBlock ?? 0n,
      toBlock: opts.toBlock ?? "latest",
    })

    return logs.map((log) => ({
      amount: log.args.amount!,
      secretHashForL2MessageConsumption: log.args.secretHashForL2MessageConsumption!,
      messageKey: log.args.key!,
      messageLeafIndex: log.args.index!,
      l1BlockNumber: log.blockNumber,
      l1TxHash: log.transactionHash,
    }))
  }
}

// // ---------------------------------------------------------------------------
// // Fake (tests)
// // ---------------------------------------------------------------------------

export class FakeDataSource implements NoteLogSource {
  private notes: NoteFacts[] = []
  private senderEventsList: Array<{
    decoded: DecodedSenderEvent
    meta: { txHash: string; l2BlockNumber: number }
  }> = []
  private recipientEventsList: DecodedRecipientEvent[] = []

  addRecipientEvent(event: DecodedRecipientEvent): void {
    this.recipientEventsList.push(event)
  }

  async getRecipientEvents(): Promise<DecodedRecipientEvent[]> {
    return [...this.recipientEventsList]
  }

  addNote(note: NoteFacts): void {
    const existing = this.notes.findIndex((n) => n.siloedNullifier === note.siloedNullifier)
    if (existing >= 0) {
      this.notes[existing] = note
    } else {
      this.notes.push(note)
    }
  }

  addSenderEvent(event: {
    decoded: DecodedSenderEvent
    meta: { txHash: string; l2BlockNumber: number }
  }): void {
    this.senderEventsList.push(event)
  }

  /** @deprecated Use addSenderEvent instead */
  addSenderChangeEvent(event: {
    decoded: DecodedSenderEvent
    meta: { txHash: string; l2BlockNumber: number }
  }): void {
    this.addSenderEvent(event)
  }

  async getSenderEvents(): Promise<
    Array<{ decoded: DecodedSenderEvent; meta: { txHash: string; l2BlockNumber: number } }>
  > {
    return [...this.senderEventsList]
  }

  /** @deprecated Use getSenderEvents instead */
  async getSenderChangeEvents() {
    return this.getSenderEvents()
  }

  nullifyNote(siloedNullifier: string): void {
    const note = this.notes.find((n) => n.siloedNullifier === siloedNullifier)
    if (note) note.status = NoteLiveness.Nullified
  }

  removeNote(siloedNullifier: string): void {
    this.notes = this.notes.filter((n) => n.siloedNullifier !== siloedNullifier)
  }

  /** Simulate PXE un-nullifying a note (reorg reverted its spend). */
  reactivateNote(siloedNullifier: string): void {
    const note = this.notes.find((n) => n.siloedNullifier === siloedNullifier)
    if (note) note.status = NoteLiveness.Active
  }

  /**
   * Simulate PXE's `rollbackNotesAndNullifiers(blockNumber)`:
   * - Delete active notes created after `blockNumber`.
   * - Un-nullify notes whose nullification block would be > blockNumber
   *   (simplified: just reactivate all nullified notes created ≤ blockNumber).
   */
  simulateReorg(blockNumber: number): void {
    this.notes = this.notes.filter((n) => {
      if (n.status === NoteLiveness.Active && n.l2BlockNumber > blockNumber) {
        return false
      }
      return true
    })
    for (const note of this.notes) {
      if (note.status === NoteLiveness.Nullified && note.l2BlockNumber <= blockNumber) {
        note.status = NoteLiveness.Active
      }
    }
  }

  async getNotes(): Promise<NoteFacts[]> {
    return [...this.notes]
  }

  async getNoteByHash(noteHashInner: string): Promise<NoteFacts | undefined> {
    return this.notes.find((n) => n.noteHashInner === noteHashInner)
  }

  private fakeBlockNumber = 1

  setBlockNumber(n: number): void {
    this.fakeBlockNumber = n
  }

  async getBlockNumber(): Promise<number> {
    return this.fakeBlockNumber
  }
}
