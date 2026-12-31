/**
 * The account's split bills. The chain holds each as a link record under a key the master secret
 * derives from the rollup and the split's index, so a new device reads them back by counting up from
 * 0. This Store keeps the newest version of each that this device saved or found.
 */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { findLinkRecord, LinkKind, type ContractClasses } from "@obsidion/sdk"
import { decodeSplit, type Split } from "../../core/split/splitCodec"
import type { Database, Write } from "../store/database"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"

export interface SplitRecord extends Split {
  /** Which of the account's splits it is, counting from 0: its key's index. */
  index: number
  /** The record's version on chain: each publish counts one up from the newest the device knew. */
  version: number
  /** The Operation publishing this version; absent on a version read back from the chain. */
  operationId?: string
}

export type SplitEvent =
  | ({ type: "saved"; index: number; version: number; operationId: string } & Split)
  | ({ type: "found"; index: number; version: number } & Split)

/** Only a newer version replaces a split, so a late read of the chain never undoes a change. */
export function splitTransition(
  current: SplitRecord | undefined,
  event: SplitEvent,
): SplitRecord | undefined {
  if (current && event.version <= current.version) return undefined
  const { type: _type, ...record } = event
  return record
}

export interface Splits {
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<SplitRecord>>
  /** Resolves true when the event changed the split. */
  apply(event: SplitEvent, w?: Write): Promise<boolean>
}

export function createSplits({ db }: { db: Database }): Splits {
  const store = persistentStore<SplitRecord>(db, {
    prefix: "acct/splits",
    version: 1,
    id: (record) => String(record.index),
    load: "all",
  })
  return {
    ready: store.ready,
    view: store.view,
    apply: async (event, w) =>
      (await store.apply(String(event.index), (current) => splitTransition(current, event), w)) !==
      undefined,
  }
}

export interface FoundSplit extends Split {
  version: number
}

/** The newest complete version of the split under `seed`, or null while none is published. */
export async function readSplit(
  node: Pick<AztecNode, "getPrivateLogsByTags">,
  locator: ContractClasses,
  seed: Uint8Array,
): Promise<FoundSplit | null> {
  const record = await findLinkRecord(node, locator, LinkKind.Split, seed)
  return record ? { version: record.version, ...decodeSplit(record.bytes) } : null
}
