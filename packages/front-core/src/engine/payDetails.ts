/**
 * The account's ways to get paid outside zk.money. The chain holds them as the account's pay-details
 * link record, signed by a key only its master secret derives, so a new device reads them back. This
 * Store keeps the newest version this device saved or found.
 */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { WalletError } from "@obsidion/core/errors"
import {
  findLinkPayloads,
  latestLinkRecord,
  LinkKind,
  type LinkLocatorClasses,
} from "@obsidion/sdk"
import {
  decodePayDetails,
  type PayDetails,
  type PayMethod,
} from "../core/payDetails/payDetailsCodec"
import type { Database, Write } from "./database"
import { persistentStore, type RecordSet } from "./persistentStore"
import type { ReadonlyStore } from "./store"

export interface PayDetailsRecord {
  /** The record's version on chain: each publish counts one up from the newest the device knew. */
  version: number
  /** The highest method id the account ever gave. */
  lastId: number
  methods: readonly PayMethod[]
  /** The Operation publishing this version; absent on a version read back from the chain. */
  operationId?: string
}

export type PayDetailsEvent =
  | ({ type: "saved"; version: number; operationId: string } & PayDetails)
  | ({ type: "found"; version: number } & PayDetails)

/** Only a newer version replaces the record, so a late read of the chain never undoes an edit. */
export function payDetailsTransition(
  current: PayDetailsRecord | undefined,
  event: PayDetailsEvent,
): PayDetailsRecord | undefined {
  if (current && event.version <= current.version) return undefined
  const { version, lastId, methods } = event
  return event.type === "saved"
    ? { version, lastId, methods, operationId: event.operationId }
    : { version, lastId, methods }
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
  locator: LinkLocatorClasses,
  seed: Uint8Array,
): Promise<FoundPayDetails | null> {
  const record = latestLinkRecord(await findLinkPayloads(node, locator, LinkKind.PayDetails, seed))
  if (!record) return null
  try {
    return { version: record.version, ...decodePayDetails(record.bytes) }
  } catch (e) {
    throw new WalletError("unknown", `pay details v${record.version} unreadable: ${String(e)}`)
  }
}

/** Takes the chain's record into the Store: the details on a new device, or another device's edit. */
export async function rebuildPayDetails(deps: {
  node: Pick<AztecNode, "getPrivateLogsByTags">
  locator: LinkLocatorClasses
  seed: Uint8Array
  store: Pick<PayDetailsStore, "apply">
}): Promise<void> {
  const found = await readPayDetails(deps.node, deps.locator, deps.seed)
  if (found) await deps.store.apply({ type: "found", ...found })
}
