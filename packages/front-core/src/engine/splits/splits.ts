import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { findLinkRecord, LinkKind, type ContractClasses } from "@obsidion/sdk"
import { decodeSplit, type Split } from "../../core/split/splitCodec"
import type { Database, Write } from "../store/database"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"

export interface SplitRecord extends Split {
  index: number
  version: number
  operationId?: string
}

export type SplitEvent =
  | ({ type: "saved"; index: number; version: number; operationId: string } & Split)
  | ({ type: "found"; index: number; version: number } & Split)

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

export async function readSplit(
  node: Pick<AztecNode, "getPrivateLogsByTags">,
  locator: ContractClasses,
  seed: Uint8Array,
): Promise<FoundSplit | null> {
  const record = await findLinkRecord(node, locator, LinkKind.Split, seed)
  return record ? { version: record.version, ...decodeSplit(record.bytes) } : null
}
