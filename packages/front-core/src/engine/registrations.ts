import { depositOwed, registrationStage } from "../core/services/registration"
import {
  isTerminalRegistrationPhase,
  PENDING_REGISTRATION_STORAGE_KEY,
  type PendingRegistrationPhase,
} from "./registrationRecord"
import type { Database, Reads, Write } from "./database"
import { WalletError } from "./errors"
import {
  encodeRecord,
  persistentStore,
  type PersistentStore,
  type RecordSet,
} from "./persistentStore"
import {
  isTicketSignup,
  REGISTRATION_ROUTES,
  registrationTransition,
  routeConfirmsTag,
  type RegistrationChange,
  type RegistrationEvent,
  type RegistrationRecord,
  type RegistrationRefunds,
  type RegistrationRoute,
  type RegistrationTerms,
} from "./registrationTransition"
import type { SipaDeposits } from "./sipaDeposits"
import { CompleteAddress } from "@aztec-labs/stdlib/contract"
import { ACCOUNT_STORAGE_KEY } from "../core/storages/constants"
import { completeAddressWireFormat } from "../utils/completeAddressWireFormat"
import { memoryStore, type ReadonlyStore } from "./store"

export * from "./registrationTransition"

const PREFIX = "acct/registrations"

/** A record's id: its lowercase address. */
export const registrationId = (sipaAddress: string) => sipaAddress.toLowerCase()

/** Device-wide keys older builds kept beside the records, on the page's database. */
const SIDE = {
  replaced: "webwallet.registration.replaced",
  confirmed: "webwallet.registration.confirmed",
  refunds: "webwallet.registration.refunds",
  recovery: "webwallet.registration.recovery",
  noticeAck: "webwallet.registration.noticeAck",
  route: "webwallet.registration.route",
} as const
const termsKey = (account: string, tag: string) =>
  `webwallet.registration.terms:${account.toLowerCase()}:${tag.toLowerCase()}`

const PHASES = new Set<PendingRegistrationPhase>([
  "awaiting_deposit",
  "funded",
  "confirmed",
  "failed_taken",
  "failed_terminal",
])

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const unreadable = (detail: string) => new WalletError("unknown", `registrations: ${detail}`)

/** A saved record as this store keeps it. Anything else fails the open. */
function carried(value: unknown): RegistrationRecord {
  if (!isObject(value)) throw unreadable("a saved record is not one")
  const strings = ["account", "tag", "nameHash", "l2Address", "sipaAddress", "depositToken"]
  const numbers = ["l1ChainId", "retries", "startTime"]
  if (
    !strings.every((k) => typeof value[k] === "string") ||
    !numbers.every((k) => typeof value[k] === "number") ||
    typeof value.fee !== "string" ||
    typeof value.beneficiary !== "string" ||
    typeof value.broadcast !== "boolean" ||
    !PHASES.has(value.phase as PendingRegistrationPhase)
  )
    throw unreadable(`the saved record at ${String(value.sipaAddress)} is not one`)
  const { nextAttemptAt, ...record } = value
  void nextAttemptAt
  return record as unknown as RegistrationRecord
}

/** The L2 address of the namespace's saved account. Unlock rewrites any older layout to v5. */
async function ownAddress(raw: string | undefined): Promise<string | undefined> {
  const saved = sideValue(raw)
  const complete = isObject(saved) ? saved.completeAddress : undefined
  if (typeof complete !== "string" || completeAddressWireFormat(complete) !== "v5") return undefined
  return (await CompleteAddress.fromString(complete)).address.toString().toLowerCase()
}

function parsed(raw: string, what: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    throw unreadable(`${what} do not parse`)
  }
}

/** A side key's value as older builds' readers took it: one that does not parse reads as absent. */
function sideValue(raw: string | undefined): unknown {
  try {
    return raw === undefined ? undefined : JSON.parse(raw)
  } catch {
    return undefined
  }
}

const newestFirst = (records: Iterable<RegistrationRecord>) =>
  [...records].sort((a, b) => b.startTime - a.startTime)

/** Whether an older build confirmed the tag and never owed the address's broadcast. */
function confirmedUnpublished(
  record: RegistrationRecord,
  deposit: Awaited<ReturnType<SipaDeposits["get"]>>,
): boolean {
  if (isTerminalRegistrationPhase(record.phase)) return false
  if (record.broadcast || record.replaced?.broadcastSpent || isTicketSignup(record.terms))
    return false
  if (deposit?.broadcast) return false
  return (
    record.tagConfirmed === true ||
    routeConfirmsTag(record.route) ||
    !depositOwed(registrationStage(record, { deposit }))
  )
}

export interface RegistrationsDeps {
  /** The account's database. */
  db: Database
  /** The page's database, where older builds kept the device-wide side keys. */
  legacy: Pick<Reads, "getMany">
  /** The account's SIPA deposits: an owed broadcast is filed on the address's record. */
  deposits: Pick<SipaDeposits, "ready" | "get" | "apply">
  /** Whether the namespace is an account's: a page with no account files no registration. */
  account: boolean
}

/**
 * The account's registrations, one record per registration SIPA, keyed by lowercase address. A
 * record changes only through `registrationTransition`, and none is ever removed. Every record
 * loads. A failed open reports `failed` and every write rejects.
 */
export interface RegistrationStore {
  readonly view: ReadonlyStore<RecordSet<RegistrationRecord>>
  readonly ready: Promise<void>
  get(sipaAddress: string, w?: Write): Promise<RegistrationRecord | undefined>
  /** The change when `event` changed the record. */
  apply(
    sipaAddress: string,
    event: RegistrationEvent,
    w?: Write,
  ): Promise<RegistrationChange | undefined>
  /** Applies each event to its record in order, in one transaction. */
  applyAll(
    events: readonly (readonly [string, RegistrationEvent])[],
    w?: Write,
  ): Promise<RegistrationChange[]>
}

export function createRegistrations(deps: RegistrationsDeps): RegistrationStore {
  const { db, legacy } = deps

  /**
   * Version 1 carries every legacy record, then folds the side keys that name one of them onto it.
   * A record an older build confirmed and never published gets its broadcast owed. Corrupt records
   * fail the open, which keeps the saved bytes.
   */
  const migrate = async (from: number | undefined, w: Write): Promise<void> => {
    if (from !== undefined)
      throw new WalletError("invariant", `registrations: unknown version ${from}`)
    const records = new Map<string, RegistrationRecord>()
    const blob = await w.get(PENDING_REGISTRATION_STORAGE_KEY)
    if (blob !== undefined) {
      const saved = parsed(blob, "the saved records")
      if (!isObject(saved)) throw unreadable("the saved records are not a record map")
      for (const value of Object.values(saved)) {
        const record = carried(value)
        records.set(registrationId(record.sipaAddress), record)
      }
    }
    // The archive is device-wide: a record is this namespace's when a live one names its account,
    // or when it registers the namespace's own address.
    const accounts = new Set([...records.values()].map((r) => r.account.toLowerCase()))
    const address = await ownAddress(await w.get(ACCOUNT_STORAGE_KEY))
    const ours = (r: RegistrationRecord) =>
      accounts.has(r.account.toLowerCase()) || r.l2Address.toLowerCase() === address

    const keys = Object.values(SIDE)
    const side = Object.fromEntries(
      (await legacy.getMany(keys)).map((raw, i) => [keys[i], raw]),
    ) as Record<(typeof keys)[number], string | undefined>

    const replaced = side[SIDE.replaced]
    if (replaced !== undefined) {
      const list = parsed(replaced, "the replaced records")
      if (!Array.isArray(list)) throw unreadable("the replaced records are not a list")
      for (const value of list) {
        const record = carried(value)
        const id = registrationId(record.sipaAddress)
        if (ours(record) && !records.has(id)) records.set(id, record)
      }
    }
    if (records.size === 0) return

    const fold = (id: string, patch: Partial<RegistrationRecord>) => {
      const record = records.get(id)
      if (record) records.set(id, { ...record, ...patch })
    }
    const notice = (id: string, patch: NonNullable<RegistrationRecord["notice"]>) =>
      fold(id, { notice: { ...records.get(id)?.notice, ...patch } })
    const newestOf = (match: (r: RegistrationRecord) => boolean) =>
      newestFirst(records.values()).find(match)

    const pairs = new Map<string, RegistrationRecord>()
    for (const record of newestFirst(records.values())) {
      const key = termsKey(record.account, record.tag)
      if (!pairs.has(key)) pairs.set(key, record)
    }
    const terms = await legacy.getMany([...pairs.keys()])
    for (const [i, record] of [...pairs.values()].entries()) {
      const value = sideValue(terms[i])
      if (!isObject(value)) continue
      const { account, tag, ...kept } = value
      void account
      void tag
      fold(registrationId(record.sipaAddress), { terms: kept as unknown as RegistrationTerms })
    }

    const confirmed = sideValue(side[SIDE.confirmed])
    if (Array.isArray(confirmed))
      for (const address of confirmed)
        if (typeof address === "string") fold(registrationId(address), { tagConfirmed: true })

    const refunds = sideValue(side[SIDE.refunds])
    if (isObject(refunds))
      for (const [address, evidence] of Object.entries(refunds)) {
        if (!isObject(evidence) || !Array.isArray(evidence.txHashes)) continue
        const { txHashes, amounts } = evidence as unknown as RegistrationRefunds
        fold(registrationId(address), { refunds: { txHashes, ...(amounts ? { amounts } : {}) } })
      }

    const recoveryTag = side[SIDE.recovery]
    const recovered =
      recoveryTag && newestOf((r) => r.tag === recoveryTag && r.phase === "confirmed")
    if (recovered) notice(registrationId(recovered.sipaAddress), { recovery: true })

    const ack = side[SIDE.noticeAck]
    const acknowledged =
      ack &&
      newestOf((r) => `${r.account.toLowerCase()}:${r.endTime ?? r.startTime}:${r.phase}` === ack)
    if (acknowledged) notice(registrationId(acknowledged.sipaAddress), { acknowledged: true })

    const route = sideValue(side[SIDE.route])
    if (isObject(route) && REGISTRATION_ROUTES.includes(route.route as RegistrationRoute)) {
      const tagged = newestOf((r) => r.tag === route.tag)
      if (tagged)
        fold(registrationId(tagged.sipaAddress), { route: route.route as RegistrationRoute })
    }

    const at = Date.now()
    for (const [id, record] of records) {
      w.put(`${PREFIX}/${id}`, encodeRecord(record))
      if (!confirmedUnpublished(record, await deps.deposits.get(id, w))) continue
      await deps.deposits.apply(
        id,
        {
          type: "broadcastOwed",
          address: id,
          owed: { kind: "registration", source: { type: "registration", account: record.account } },
          at,
        },
        w,
      )
    }
  }

  // The migration owes broadcasts on the deposit records, so it opens once their store has.
  const opening: Promise<PersistentStore<RegistrationRecord>> = deps.deposits.ready.then(() =>
    persistentStore<RegistrationRecord>(db, {
      prefix: PREFIX,
      version: 1,
      id: (record) => registrationId(record.sipaAddress),
      migrate,
      load: "all",
    }),
  )
  const view = memoryStore<RecordSet<RegistrationRecord>>({
    records: [],
    loaded: false,
    failed: false,
  })
  const ready = opening.then((store) => {
    const follow = () => view.set(store.view.get())
    store.view.subscribe(follow)
    follow()
    return store.ready
  })
  void ready.then(undefined, () => view.set({ ...view.get(), failed: true }))

  const writing = async <T>(
    w: Write | undefined,
    fn: (store: PersistentStore<RegistrationRecord>, w: Write) => Promise<T>,
  ): Promise<T> => {
    if (!deps.account)
      throw new WalletError("wallet.notReady", "registrations: no account to file one under")
    const store = await opening
    if (w) return fn(store, w)
    await store.ready
    return db.write((w) => fn(store, w))
  }
  const applyAll: RegistrationStore["applyAll"] = (events, w) =>
    writing(w, async (store, w) => {
      const changes: RegistrationChange[] = []
      const now = Date.now()
      for (const [address, event] of events) {
        // The store's own queue for `w`: concurrent changes to one record each read the last.
        await store.apply(
          registrationId(address),
          (current) => {
            const change = registrationTransition(current, event, now)
            if (change) changes.push(change)
            return change?.record
          },
          w,
        )
      }
      return changes
    })

  return {
    view: view.readonly,
    ready,
    async get(sipaAddress, w) {
      return (await opening).get(registrationId(sipaAddress), w)
    },
    applyAll,
    async apply(sipaAddress, event, w) {
      const [change] = await applyAll([[sipaAddress, event]], w)
      return change
    },
  }
}
