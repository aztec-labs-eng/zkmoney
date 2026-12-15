/**
 * The account's other ways to get paid. The chain holds them as the account's pay-details link
 * record, signed by a key only its master secret derives, so a new device reads them back. This
 * Store keeps the newest version this device saved or found.
 */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { findLinkRecord, LinkKind, type ContractClasses } from "@obsidion/sdk"
import {
  decodePayDetails,
  type PayDetails,
  type PayMethod,
} from "../../core/payDetails/payDetailsCodec"
import type { Database, Write } from "../store/database"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"

export interface PayDetailsRecord {
  /** The record's version on chain: each publish counts one up from the newest the device knew. */
  version: number
  /** The highest method id the account ever gave. */
  lastId: number
  methods: readonly PayMethod[]
  /** The Operation publishing this version; absent on a version read back from the chain. */
  operationId?: string
  /**
   * The ids of the ways this device leaves off its receive link. It stays on the device and is never
   * published, so another device shows every way.
   */
  hidden?: readonly number[]
}

export type PayDetailsEvent =
  | ({ type: "saved"; version: number; operationId: string } & PayDetails)
  | ({ type: "found"; version: number } & PayDetails)
  /** Shows or hides one way on this device's receive link. */
  | { type: "shown"; id: number; on: boolean }

/**
 * Only a newer version replaces the record, so a late read of the chain never undoes an edit. A new
 * version keeps the ways this device hides.
 */
export function payDetailsTransition(
  current: PayDetailsRecord | undefined,
  event: PayDetailsEvent,
): PayDetailsRecord | undefined {
  if (event.type === "shown") {
    if (!current || (current.hidden ?? []).includes(event.id) !== event.on) return undefined
    const rest = (current.hidden ?? []).filter((id) => id !== event.id)
    return { ...current, hidden: event.on ? rest : [...rest, event.id] }
  }
  if (current && event.version <= current.version) return undefined
  const { version, lastId, methods } = event
  const hidden = current?.hidden?.length ? { hidden: current.hidden } : {}
  return event.type === "saved"
    ? { version, lastId, methods, operationId: event.operationId, ...hidden }
    : { version, lastId, methods, ...hidden }
}

export interface PayDetailsStore {
  readonly ready: Promise<void>
  /** Holds one record once the account has saved or found its details. */
  readonly view: ReadonlyStore<RecordSet<PayDetailsRecord>>
  /** Resolves true when the event changed the record. */
  apply(event: PayDetailsEvent, w?: Write): Promise<boolean>
}

const ID = "current"

export function createPayDetails({ db }: { db: Database }): PayDetailsStore {
  const store = persistentStore<PayDetailsRecord>(db, {
    prefix: "acct/payDetails",
    version: 1,
    id: () => ID,
    load: "all",
  })
  return {
    ready: store.ready,
    view: store.view,
    apply: async (event, w) =>
      (await store.apply(ID, (current) => payDetailsTransition(current, event), w)) !== undefined,
  }
}

export interface FoundPayDetails extends PayDetails {
  version: number
}

/** The newest complete version of the record under `seed`, or null while none is published. */
export async function readPayDetails(
  node: Pick<AztecNode, "getPrivateLogsByTags">,
  locator: ContractClasses,
  seed: Uint8Array,
): Promise<FoundPayDetails | null> {
  const record = await findLinkRecord(node, locator, LinkKind.PayDetails, seed)
  return record ? { version: record.version, ...decodePayDetails(record.bytes) } : null
}
