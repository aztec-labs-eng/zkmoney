import type { Address, Hex } from "viem"
import {
  BRIDGE_IN_TERMINAL,
  type BridgeInPays,
  type BridgeInQuote,
  type BridgeInRecord,
  type BridgeInStatus,
} from "../../core/services/crossChain/types"
import type { Database, Write } from "../store/database"
import { WalletError } from "../errors"
import { loadRecords, persistentStore } from "../store/persistentStore"
import type { Loaded } from "../store/recordSource"
import { derived, type ReadonlyStore } from "../store/store"

const PREFIX = "acct/bridgeIns"

const lower = (hash: string) => hash.toLowerCase()

export const isBridgeInPending = (record: Pick<BridgeInRecord, "status">) =>
  !BRIDGE_IN_TERMINAL.includes(record.status)

export const bridgeInSentAs = (
  record: Pick<BridgeInRecord, "originTxHash" | "replacedHashes">,
  hash: string | undefined,
) =>
  hash !== undefined &&
  [record.originTxHash, ...(record.replacedHashes ?? [])].some(
    (h) => h !== undefined && lower(h) === lower(hash),
  )

export interface BridgeInStart {
  originChainId: number
  depositor: Address
  recipient: Address
  symbol: string
  inputDecimals: number
  outputSymbol: string
  outputDecimals: number
  outputToken: Address
  quote: BridgeInQuote
  feeUsd?: string
  nonceHint: number
  startTime: number
  pays?: BridgeInPays
  sweepFee?: string
}

export type BridgeInEvent =
  | { type: "started"; id: string; start: BridgeInStart }
  | { type: "sent"; originTxHash: Hex; nonce?: number }
  | { type: "rebuilt"; record: BridgeInRecord }
  | { type: "originRead"; originTxHash: Hex }
  | { type: "read"; nonce?: number; nonceHint?: number }
  | { type: "reported"; status: BridgeInStatus; at: number }
  | { type: "dropped"; at: number }

export function bridgeInTransition(
  current: BridgeInRecord | undefined,
  event: BridgeInEvent,
): BridgeInRecord | undefined {
  switch (event.type) {
    case "started": {
      if (current) return undefined
      const { quote, pays, feeUsd } = event.start
      const bridged = quote.bridged?.symbol === event.start.symbol ? undefined : quote.bridged
      const call = quote.txs.at(-1)
      if (!call) throw new WalletError("invariant", "bridgeIns: a quote with no bridge call")
      return {
        id: event.id,
        originChainId: event.start.originChainId,
        depositor: event.start.depositor,
        recipient: event.start.recipient,
        symbol: event.start.symbol,
        inputAmount: quote.inputAmount.toString(),
        outputAmount: quote.outputAmount.toString(),
        fee: quote.fee.toString(),
        ...(feeUsd !== undefined && { feeUsd }),
        inputDecimals: event.start.inputDecimals,
        outputSymbol: event.start.outputSymbol,
        outputDecimals: event.start.outputDecimals,
        outputToken: event.start.outputToken,
        ...(bridged && { bridged: { ...bridged, amount: bridged.amount.toString() } }),
        status: "signing",
        startTime: event.start.startTime,
        call: { to: call.to, data: call.data },
        nonceHint: event.start.nonceHint,
        ...(quote.expiresAt !== undefined && { quoteExpiresAt: quote.expiresAt }),
        ...(pays && { pays }),
        ...(event.start.sweepFee !== undefined && { sweepFee: event.start.sweepFee }),
      }
    }
    case "sent": {
      if (!current || !isBridgeInPending(current)) return undefined
      const { originTxHash: hash, nonce = current.nonce } = event
      if (current.status === "signing")
        return { ...current, status: "pending", originTxHash: hash, nonce }
      if (!current.originTxHash || bridgeInSentAs(current, hash)) return undefined
      return {
        ...current,
        originTxHash: hash,
        replacedHashes: [...(current.replacedHashes ?? []), current.originTxHash],
        nonce,
      }
    }
    case "rebuilt":
      return current?.status === "filled" ? undefined : event.record
    case "originRead":
      return !current || current.originTxHash
        ? undefined
        : { ...current, originTxHash: event.originTxHash }
    case "read": {
      if (current?.status !== "pending") return undefined
      return { ...current, nonce: event.nonce, nonceHint: event.nonceHint }
    }
    case "reported": {
      const { status, at } = event
      const refund = current?.status === "expired" && status.status === "refunded"
      if (!refund && (current?.status !== "pending" || status.status === current.status))
        return undefined
      return { ...current, ...status, ...(isBridgeInPending(status) ? {} : { endTime: at }) }
    }
    case "dropped":
      return current?.status === "signing"
        ? { ...current, status: "failed", endTime: event.at }
        : undefined
  }
}

export interface BridgeIns {
  readonly list: ReadonlyStore<Loaded<BridgeInRecord>>
  readonly ready: Promise<void>
  all(): Promise<readonly BridgeInRecord[]>
  get(id: string): Promise<BridgeInRecord | undefined>
  start(start: BridgeInStart): Promise<BridgeInRecord>
  markSent(id: string, originTxHash: Hex): Promise<BridgeInRecord | undefined>
  rebuild(record: Omit<BridgeInRecord, "id">, w?: Write): Promise<BridgeInRecord | undefined>
  apply(
    id: string,
    events: readonly BridgeInEvent[],
    w?: Write,
  ): Promise<BridgeInRecord | undefined>
}

export const bridgeInDelivers = (record: Pick<BridgeInRecord, "status">) =>
  record.status === "signing" || record.status === "pending" || record.status === "filled"

export const bridgeInPaying = (records: readonly BridgeInRecord[], address: string) =>
  records.find((r) => !r.pays && bridgeInDelivers(r) && lower(r.recipient) === lower(address))

export const bridgePaymentHold = (
  records: readonly BridgeInRecord[],
  payee: string,
  pays: (paid: BridgeInPays, startTime: number) => boolean = () => false,
): string | undefined =>
  records.find(
    (r) =>
      !!r.pays &&
      bridgeInDelivers(r) &&
      (r.recipient.toLowerCase() === payee.toLowerCase() || pays(r.pays, r.startTime)),
  )?.id

export function createBridgeIns({
  db,
  newId = () => crypto.randomUUID(),
}: {
  db: Database
  newId?: () => string
}): BridgeIns {
  const store = persistentStore<BridgeInRecord>(db, {
    prefix: PREFIX,
    version: 1,
    id: (record) => record.id,
    load: "all",
  })
  const list = derived([store.view], ({ records, loaded, failed }) => ({
    records: [...records].sort((a, b) => b.startTime - a.startTime),
    hydrated: loaded && !failed,
  }))
  const apply: BridgeIns["apply"] = (id, events, w) =>
    store.apply(
      id,
      (current) => {
        let next = current
        for (const event of events) next = bridgeInTransition(next, event) ?? next
        return next === current ? undefined : next
      },
      w,
    )
  return {
    list,
    ready: store.ready,
    all: () => loadRecords(store.view),
    get: (id) => store.get(id),
    async start(start) {
      const id = `bridge-in:${newId()}`
      const record = await apply(id, [{ type: "started", id, start }])
      if (!record) throw new WalletError("invariant", `bridgeIns: ${id} already saved`)
      return record
    },
    markSent: (id, originTxHash) => apply(id, [{ type: "sent", originTxHash }]),
    async rebuild(rebuilt, within) {
      const { originTxHash: hash, fillTxHash: fill } = rebuilt
      if (!hash && !fill) throw new WalletError("invariant", "bridgeIns: a rebuild with no hash")
      await store.ready
      const save = async (w: Write) => {
        const saved = (await loadRecords(store.view)).find(
          (r) =>
            bridgeInSentAs(r, hash) ||
            (!!fill &&
              !!r.fillTxHash &&
              lower(r.fillTxHash) === lower(fill) &&
              lower(r.recipient) === lower(rebuilt.recipient)),
        )
        const id = saved?.id ?? `bridge-in:${newId()}`
        const record = { ...rebuilt, id }
        return store.apply(
          id,
          (current) => bridgeInTransition(current, { type: "rebuilt", record }),
          w,
        )
      }
      return within ? save(within) : db.write(save)
    },
    apply,
  }
}
