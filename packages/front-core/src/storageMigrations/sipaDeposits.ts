/**
 * Storage migration: older builds' SIPA deposits, broadcasts, slots and pool entries, the hash each
 * saved broadcast held, and each deposit's decimal amount. Remove when no supported build older
 * than the one that writes `acct/sipaDeposits` v6 remains and the rollup migration (ZKM-1625) reads
 * no deposit blob. Each version's step may go sooner, once no supported build older than the one
 * that writes that version remains.
 */
import type { Database, Write } from "../engine/store/database"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { WalletError } from "../engine/errors"
import type { OperationRecord } from "../engine/operations/operationTransition"
import { decodeRecord, encodeRecord } from "../engine/store/persistentStore"
import { broadcastStub, sipaDepositId } from "../engine/deposits/sipaDepositTransition"
import type {
  BroadcastSource,
  SipaBroadcast,
  SipaBroadcastWait,
  SipaDeposit,
  SipaDepositsDeps,
  SipaSlot,
} from "../engine/deposits/sipaDeposits"
import { logger } from "../utils/logger"
import { decimalToAtomic } from "./displayAmounts"

export const KEY_SIPA_DEPOSITS = "@obsidion/sipa-deposits/records"

const DEAD_FIELDS = ["lastScannedBlock", "unresolvedSweepBlocks", "historyScanned", "lastScanAt"]

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export function sipaInBaseUnits(record: SipaDeposit): SipaDeposit {
  if (typeof record.amountAtomic === "string" && !("amount" in record)) return record
  const { amount, ...kept } = record as SipaDeposit & { amount: unknown }
  const atomic = decimalToAtomic(amount, record.tokenDecimals ?? DEFAULT_DECIMALS)
  return { ...kept, amountAtomic: atomic.toString() }
}

function upgraded(value: unknown): SipaDeposit | undefined {
  if (!isObject(value) || typeof value.sipaAddress !== "string" || typeof value.phase !== "string")
    return undefined
  const { error, ...rest } = value
  const record = sipaInBaseUnits(
    Object.fromEntries(
      Object.entries(rest).filter(([field]) => !DEAD_FIELDS.includes(field)),
    ) as unknown as SipaDeposit,
  )
  return typeof error === "string" && !record.failure
    ? { ...record, failure: { code: "unknown", detail: error } }
    : record
}

export function decodeSipaDeposits(raw: string | undefined): [string, SipaDeposit][] {
  if (raw === undefined) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    logger.warn("[sipaDeposits] the saved deposits do not parse; the chain refills them")
    return []
  }
  if (!isObject(parsed)) {
    logger.warn("[sipaDeposits] the saved deposits are not a record map; the chain refills them")
    return []
  }
  const out: [string, SipaDeposit][] = []
  for (const [key, value] of Object.entries(parsed)) {
    const record = upgraded(value)
    if (record) out.push([sipaDepositId(record.sipaAddress), record])
    else logger.warn(`[sipaDeposits] skipped the saved deposit ${key}: not a deposit record`)
  }
  return out
}

export const BROADCASTS_STORAGE_KEY = "@obsidion/sipa-broadcasts"

type HashedJob = SipaBroadcast & { txHash?: string }

const LEGACY_WAITS: Record<string, SipaBroadcastWait> = {
  "Waiting for unlock": "unlock",
  "Waiting for the tag to register": "registration",
  "Waiting for the balance move": "balanceMove",
}

function legacyOutcome(text: unknown): Pick<SipaBroadcast, "wait" | "failure"> {
  if (typeof text !== "string") return {}
  const wait = LEGACY_WAITS[text]
  if (wait) return { wait }
  return text === "The network dropped the broadcast"
    ? { failure: { code: "deposit.broadcastDropped" } }
    : { failure: { code: "deposit.broadcastFailed", detail: text } }
}

export function decodeBroadcasts(
  raw: string | undefined,
  scope: string | null,
): [string, SipaBroadcast][] {
  let parsed: unknown
  try {
    parsed = raw === undefined ? undefined : JSON.parse(raw)
  } catch {
    logger.warn("[sipaDeposits] the saved broadcasts do not parse")
    return []
  }
  if (!isObject(parsed)) return []
  return Object.values(parsed).flatMap((value): [string, SipaBroadcast][] => {
    if (!isObject(value) || typeof value.address !== "string" || !isObject(value.source)) return []
    if ((value.scope ?? null) !== scope) return []
    const job = Object.fromEntries(
      Object.entries(value).filter(([k]) => !["address", "scope", "lastError"].includes(k)),
    ) as unknown as SipaBroadcast
    return [[sipaDepositId(value.address), { ...job, ...legacyOutcome(value.lastError) }]]
  })
}

function withSlotSource(record: SipaDeposit): SipaDeposit {
  const source = record.broadcast?.source as (BroadcastSource & Partial<SipaSlot>) | undefined
  if (source?.type !== "slot" || source.day === undefined || source.nonce === undefined)
    return record
  const { day, nonce, deployment } = source
  return {
    ...record,
    slot: record.slot ?? { day, nonce, ...(deployment ? { deployment } : {}) },
    broadcast: { ...record.broadcast!, source: { type: "slot" } },
  }
}

interface LegacySlot extends SipaSlot {
  address: string
  published: boolean
  broadcastTxHash?: string
  pooled: boolean
}

const isLegacySlot = (v: unknown): v is Omit<LegacySlot, "pooled"> =>
  isObject(v) &&
  typeof v.address === "string" &&
  Number.isInteger(v.day) &&
  Number.isInteger(v.nonce) &&
  typeof v.published === "boolean"

export function decodeSlots(values: readonly string[]): LegacySlot[] {
  return values.flatMap((raw) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return []
    }
    const pooled = Array.isArray(parsed)
    const entries = (pooled ? parsed : [parsed]) as unknown[]
    return entries.flatMap((v) => (isLegacySlot(v) ? [{ ...v, pooled }] : []))
  })
}

function adoptSlot(record: SipaDeposit, legacy: LegacySlot, at: number): SipaDeposit {
  const { day, nonce, deployment } = legacy
  const slot = record.slot ?? { day, nonce, ...(deployment ? { deployment } : {}) }
  if (record.broadcast || (legacy.published && !legacy.pooled)) return { ...record, slot }
  const job: HashedJob = legacy.pooled
    ? {
        kind: "pool",
        source: { type: "slot" },
        state: "landed",
        createdAt: at,
        failures: 0,
      }
    : {
        kind: "deposit",
        source: { type: "slot" },
        state: legacy.broadcastTxHash ? "sent" : "queued",
        createdAt: at,
        shownAt: at,
        failures: 0,
        ...(legacy.broadcastTxHash ? { txHash: legacy.broadcastTxHash } : {}),
      }
  return { ...record, slot, broadcast: job }
}

export async function migrateSipaDeposits(
  from: number | undefined,
  w: Write,
  deps: { db: Database; prefix: string; legacy: SipaDepositsDeps["legacy"]; now: () => number },
): Promise<void> {
  const { db, prefix } = deps
  if (from !== undefined && from !== 1 && from !== 2 && from !== 3 && from !== 4 && from !== 5)
    throw new WalletError("invariant", `sipaDeposits: unknown version ${from}`)
  const held = new Set((await db.range(`${prefix}/`)).map(([key]) => key.slice(prefix.length + 1)))
  const read = async (id: string) => {
    const raw = await w.get(`${prefix}/${id}`)
    return raw === undefined ? undefined : (decodeRecord(raw) as SipaDeposit)
  }
  const save = (record: SipaDeposit) => {
    const id = sipaDepositId(record.sipaAddress)
    held.add(id)
    w.put(`${prefix}/${id}`, encodeRecord(record))
  }
  if ((from ?? 0) < 3) await toVersion3(from, held, read, save, deps, w)
  if ((from ?? 0) < 4)
    for (const id of held) {
      const record = await read(id)
      if (!record) continue
      const { funding, ...unread } = record as Omit<SipaDeposit, "funding"> & { funding?: string }
      if (funding === "bridge") save(unread)
      else if (funding === "transfer") save({ ...unread, funding: "plain" })
    }
  if ((from ?? 0) < 5)
    for (const id of held) {
      const record = await read(id)
      const job = record?.broadcast as HashedJob | undefined
      if (!record || !job) continue
      const { txHash, ...kept } = job
      if (txHash && (job.state === "sent" || job.state === "proving")) {
        const operationId = await sentOperation(job, txHash, w)
        save({ ...record, broadcast: { ...kept, state: "sent", operationId } })
      } else if (job.state === "sent") {
        save({ ...record, broadcast: { ...kept, state: "queued" } })
      } else if (txHash !== undefined) {
        save({ ...record, broadcast: kept })
      }
    }
  for (const id of held) {
    const record = await read(id)
    const next = record && sipaInBaseUnits(record)
    if (next && next !== record) save(next)
  }
}

const OPERATIONS = "acct/operations"

async function sentOperation(job: HashedJob, txHash: string, w: Write): Promise<string> {
  const raw = job.operationId && (await w.get(`${OPERATIONS}/${job.operationId}`))
  const own = raw ? (decodeRecord(raw) as OperationRecord) : undefined
  const op: OperationRecord =
    own && own.endedAt === undefined
      ? { ...own, state: "sent", txHash }
      : {
          operationId: `legacy-${txHash}`,
          flow: "deposit",
          summary: "",
          resumable: true,
          background: true,
          state: "sent",
          startedAt: job.createdAt,
          txHash,
        }
  w.put(`${OPERATIONS}/${op.operationId}`, encodeRecord(op))
  return op.operationId
}

async function toVersion3(
  from: number | undefined,
  held: Set<string>,
  read: (id: string) => Promise<SipaDeposit | undefined>,
  save: (record: SipaDeposit) => void,
  deps: { legacy: SipaDepositsDeps["legacy"]; now: () => number },
  w: Write,
): Promise<void> {
  if (from === undefined) {
    for (const [id, record] of decodeSipaDeposits(await w.get(KEY_SIPA_DEPOSITS)))
      if (!held.has(id)) save(record)
  }
  if (from !== 2 && deps.legacy) {
    const { db: page, scope } = deps.legacy
    for (const [id, job] of decodeBroadcasts(await page.get(BROADCASTS_STORAGE_KEY), scope)) {
      const record = await read(id)
      if (!record?.broadcast) save({ ...(record ?? broadcastStub(id, job)), broadcast: job })
    }
  }
  for (const id of held) {
    const record = await read(id)
    const moved = record && withSlotSource(record)
    if (moved && moved !== record) save(moved)
  }
  const slots = deps.legacy?.slots
  const legacySlots = slots ? decodeSlots((await slots.range("")).map(([, value]) => value)) : []
  const at = deps.now()
  for (const legacy of legacySlots) {
    const record = await read(sipaDepositId(legacy.address))
    if (record) save(adoptSlot(record, legacy, at))
  }
  const pooled = new Set(legacySlots.flatMap((s) => (s.pooled ? [sipaDepositId(s.address)] : [])))
  for (const id of held) {
    const record = await read(id)
    const job = record?.broadcast
    if (record && job?.kind === "pool" && job.state === "landed" && !pooled.has(id))
      save({ ...record, broadcast: { ...job, kind: "deposit", shownAt: job.shownAt ?? at } })
  }
}
