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
  version: number
  lastId: number
  methods: readonly PayMethod[]
  operationId?: string
  hidden?: readonly number[]
}

export type PayDetailsEvent =
  | ({ type: "saved"; version: number; operationId: string } & PayDetails)
  | ({ type: "found"; version: number } & PayDetails)
  | { type: "shown"; id: number; on: boolean }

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
  readonly view: ReadonlyStore<RecordSet<PayDetailsRecord>>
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

export async function readPayDetails(
  node: Pick<AztecNode, "getPrivateLogsByTags">,
  locator: ContractClasses,
  seed: Uint8Array,
): Promise<FoundPayDetails | null> {
  const record = await findLinkRecord(node, locator, LinkKind.PayDetails, seed)
  return record ? { version: record.version, ...decodePayDetails(record.bytes) } : null
}
