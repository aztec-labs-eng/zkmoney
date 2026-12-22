import { TransactionNotFoundError, TransactionReceiptNotFoundError, type PublicClient } from "viem"
import type { Database, Reads, Write } from "../store/database"
import { WalletError } from "../errors"
import {
  loadRecords,
  persistentStore,
  type PersistentStore,
  type RecordSet,
} from "../store/persistentStore"
import {
  isTerminalRegistrationPhase,
  isTicketSignup,
  registrationId,
  routeConfirmsTag,
  type PendingRegistrationRecord,
  type SubmittedTx,
} from "./registrationRecord"
import {
  LINK_BINDING,
  registrationTransition,
  type RegistrationChange,
  type RegistrationEvent,
} from "./registrationTransition"
import type { SipaDeposits } from "../deposits/sipaDeposits"
import { memoryStore, type ReadonlyStore } from "../store/store"
import type { UnresolvedSendState } from "./unresolvedSends"
import { migrateRegistrations } from "../../storageMigrations/registrations"

export * from "./registrationTransition"

const PREFIX = "acct/registrations"

const newestFirst = (records: Iterable<PendingRegistrationRecord>) =>
  [...records].sort((a, b) => b.startTime - a.startTime)

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const ofWallet = (record: PendingRegistrationRecord, l2Address?: string) =>
  l2Address === undefined || sameAddress(record.l2Address, l2Address)
const isFailed = (record: PendingRegistrationRecord) =>
  record.phase === "failed_taken" || record.phase === "failed_terminal"

export function latestRegistration(
  records: readonly PendingRegistrationRecord[],
  account: string,
): PendingRegistrationRecord | null {
  return newestFirst(records).find((r) => sameAddress(r.account, account)) ?? null
}

export function currentRegistration(
  records: readonly PendingRegistrationRecord[],
  l2Address?: string,
): PendingRegistrationRecord | null {
  return (
    newestFirst(records).find(
      (r) => !isTerminalRegistrationPhase(r.phase) && ofWallet(r, l2Address),
    ) ?? null
  )
}

export function registrationSpentLink(
  records: readonly PendingRegistrationRecord[],
  paylinkId: string,
  burns: readonly { recipient: string; phase: string }[],
): boolean {
  return records.some((r) => {
    if (r.terms?.paylinkId !== paylinkId) return false
    const sipa = r.sipaAddress.toLowerCase()
    return burns.some((b) => b.recipient.toLowerCase() === sipa && b.phase !== "failed")
  })
}

export function latestFailedRegistration(
  records: readonly PendingRegistrationRecord[],
  l2Address?: string,
): PendingRegistrationRecord | null {
  return newestFirst(records).find((r) => isFailed(r) && ofWallet(r, l2Address)) ?? null
}

export function registrationAt(
  records: readonly PendingRegistrationRecord[],
  sipaAddress: string,
): PendingRegistrationRecord | null {
  return records.find((r) => sameAddress(r.sipaAddress, sipaAddress)) ?? null
}

export type RegistrationPayRun = "checking" | "sending" | "confirming" | "check" | "sent"

export function registrationPayment(
  address: string,
  record: Pick<PendingRegistrationRecord, "submittedFunding" | "fundedAt" | "sweptAt"> | null,
  hold: UnresolvedSendState,
  run?: RegistrationPayRun,
): RegistrationPayRun | "holding" | "idle" {
  if (run) return run
  if (record?.fundedAt !== undefined || record?.sweptAt !== undefined) return "idle"
  if (record?.submittedFunding) return "check"
  if (hold.status === "held" && sameAddress(hold.send.address, address)) return "holding"
  return "idle"
}

export const UNKNOWN_HASH_MS = 60 * 60 * 1000

export async function submissionGone(
  client: Pick<PublicClient, "getTransaction" | "getTransactionCount" | "getTransactionReceipt">,
  saved: SubmittedTx,
  learned: (tx: SubmittedTx) => Promise<unknown>,
  now: number,
): Promise<boolean> {
  const { txHash } = saved
  let { from, nonce } = saved
  if (from === undefined || nonce === undefined) {
    try {
      ;({ from, nonce } = await client.getTransaction({ hash: txHash }))
    } catch (e) {
      if (e instanceof TransactionNotFoundError) return now - saved.at > UNKNOWN_HASH_MS
      throw e
    }
    await learned({ ...saved, from, nonce })
  }
  const confirmed = await client.getTransactionCount({ address: from, blockTag: "latest" })
  try {
    await client.getTransactionReceipt({ hash: txHash })
    return false
  } catch (e) {
    if (!(e instanceof TransactionReceiptNotFoundError)) throw e
  }
  return confirmed > nonce
}

function inheritSpentRail(
  records: readonly PendingRegistrationRecord[],
  event: Extract<RegistrationEvent, { type: "started" }>,
): Extract<RegistrationEvent, { type: "started" }> {
  const { account, sipaAddress, replaced } = event.record
  if (replaced?.broadcastSpent) return event
  const spender = records.find(
    (r) =>
      sameAddress(r.account, account) &&
      !sameAddress(r.sipaAddress, sipaAddress) &&
      (r.broadcast || r.replaced?.broadcastSpent === true),
  )
  if (!spender) return event
  return {
    ...event,
    record: {
      ...event.record,
      replaced: {
        sipaAddress: replaced?.sipaAddress ?? spender.sipaAddress,
        refunded: replaced?.refunded ?? false,
        broadcastSpent: true,
      },
    },
  }
}

function owesBroadcast(record: PendingRegistrationRecord): boolean {
  return (
    !isTerminalRegistrationPhase(record.phase) &&
    !record.broadcast &&
    !record.replaced?.broadcastSpent &&
    !isTicketSignup(record.terms)
  )
}

export interface RegistrationsDeps {
  db: Database
  legacy: Pick<Reads, "getMany">
  deposits: Pick<SipaDeposits, "ready" | "get" | "apply">
  account: boolean
  committed?(changes: readonly RegistrationChange[]): void
  now: () => number
}

export interface RegistrationStore {
  readonly view: ReadonlyStore<RecordSet<PendingRegistrationRecord>>
  readonly ready: Promise<void>
  get(sipaAddress: string, w?: Write): Promise<PendingRegistrationRecord | undefined>
  apply(
    sipaAddress: string,
    event: RegistrationEvent,
    w?: Write,
  ): Promise<RegistrationChange | undefined>
  applyAll(
    events: readonly (readonly [string, RegistrationEvent])[],
    w?: Write,
  ): Promise<RegistrationChange[]>
  start(event: Extract<RegistrationEvent, { type: "started" }>): Promise<PendingRegistrationRecord>
  confirmTag(sipaAddress: string): Promise<RegistrationChange | undefined>
  releaseLink(sipaAddress: string): Promise<RegistrationChange | undefined>
  broadcastSent(sipaAddress: string): Promise<void>
}

export function createRegistrations(deps: RegistrationsDeps): RegistrationStore {
  const { db, legacy } = deps

  const opening: Promise<PersistentStore<PendingRegistrationRecord>> = deps.deposits.ready.then(
    () =>
      persistentStore<PendingRegistrationRecord>(db, {
        prefix: PREFIX,
        version: 1,
        id: (record) => registrationId(record.sipaAddress),
        migrate: (from, w) =>
          migrateRegistrations(from, w, {
            prefix: PREFIX,
            legacy,
            deposits: deps.deposits,
            owesBroadcast,
            now: deps.now,
          }),
        load: "all",
      }),
  )
  const view = memoryStore<RecordSet<PendingRegistrationRecord>>({
    records: [],
    loaded: false,
    failed: false,
  })
  const ready = opening.then(async (store) => {
    const follow = () => view.set(store.view.get())
    store.view.subscribe(follow)
    follow()
    await store.ready
    await loadRecords(store.view)
  })
  void ready.then(undefined, () => view.set({ ...view.get(), failed: true }))

  const writing = async <T>(
    w: Write | undefined,
    fn: (store: PersistentStore<PendingRegistrationRecord>, w: Write) => Promise<T>,
  ): Promise<T> => {
    if (!deps.account)
      throw new WalletError("wallet.notReady", "registrations: no account to file one under")
    const store = await opening
    if (w) return fn(store, w)
    await store.ready
    return db.write((w) => fn(store, w))
  }
  const applied = async (
    store: PersistentStore<PendingRegistrationRecord>,
    events: readonly (readonly [string, RegistrationEvent])[],
    w: Write,
  ) => {
    const changes: RegistrationChange[] = []
    const now = deps.now()
    for (const [address, event] of events) {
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
  }
  const own = async (
    fn: (
      store: PersistentStore<PendingRegistrationRecord>,
      w: Write,
    ) => Promise<RegistrationChange[]>,
  ) => {
    const changes = await writing(undefined, fn)
    if (changes.length > 0) deps.committed?.(changes)
    return changes
  }
  const owe = (record: PendingRegistrationRecord, w: Write) =>
    deps.deposits.apply(
      record.sipaAddress,
      {
        type: "broadcastOwed",
        address: registrationId(record.sipaAddress),
        owed: { kind: "registration", source: { type: "registration", account: record.account } },
        at: deps.now(),
      },
      w,
    )
  const others = (
    store: PersistentStore<PendingRegistrationRecord>,
    account: string,
    except: string,
  ) =>
    store.view
      .get()
      .records.filter(
        (r) =>
          sameAddress(r.account, account) &&
          !sameAddress(r.sipaAddress, except) &&
          !isTerminalRegistrationPhase(r.phase),
      )

  return {
    view: view.readonly,
    ready,
    async get(sipaAddress, w) {
      return (await opening).get(registrationId(sipaAddress), w)
    },
    applyAll: (events, w) =>
      w
        ? writing(w, (store, w) => applied(store, events, w))
        : own((store, w) => applied(store, events, w)),
    async apply(sipaAddress, event, w) {
      const [change] = w
        ? await writing(w, (store, w) => applied(store, [[sipaAddress, event]], w))
        : await own((store, w) => applied(store, [[sipaAddress, event]], w))
      return change
    },
    async start(event) {
      const { account, sipaAddress } = event.record
      let started: PendingRegistrationRecord | undefined
      await own(async (store, w) => {
        const replaced = others(store, account, sipaAddress).map(
          (r) => [r.sipaAddress, { type: "replaced" }] as const,
        )
        const changes = await applied(
          store,
          [...replaced, [sipaAddress, inheritSpentRail(store.view.get().records, event)]],
          w,
        )
        started = await store.get(registrationId(sipaAddress), w)
        if (started && routeConfirmsTag(started.route) && owesBroadcast(started))
          await owe(started, w)
        return changes
      })
      if (!started) throw new WalletError("invariant", "registrations: a start wrote no record")
      return started
    },
    async confirmTag(sipaAddress) {
      const [change] = await own(async (store, w) => {
        const changes = await applied(store, [[sipaAddress, { type: "tagConfirmed" }]], w)
        const record = await store.get(registrationId(sipaAddress), w)
        if (record && owesBroadcast(record)) await owe(record, w)
        return changes
      })
      return change
    },
    async releaseLink(sipaAddress) {
      const unbound = Object.fromEntries(LINK_BINDING.map((key) => [key, undefined]))
      const [change] = await own(async (store, w) => {
        const changes = await applied(
          store,
          [[sipaAddress, { type: "termsUpdated", terms: unbound }]],
          w,
        )
        const record = await store.get(registrationId(sipaAddress), w)
        const settled = record?.tagConfirmed === true || routeConfirmsTag(record?.route)
        if (record && settled && owesBroadcast(record)) await owe(record, w)
        return changes
      })
      return change
    },
    async broadcastSent(sipaAddress) {
      await own(async (store, w) => {
        const record = await store.get(registrationId(sipaAddress), w)
        if (!record) return []
        const spent = others(store, record.account, sipaAddress).map(
          (r) => [r.sipaAddress, { type: "predecessorBroadcast", sipaAddress }] as const,
        )
        return applied(store, [[sipaAddress, { type: "broadcastSent" }], ...spent], w)
      })
    },
  }
}
