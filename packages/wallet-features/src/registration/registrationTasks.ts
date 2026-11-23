/**
 * The registration rail's background work: detection, seeding, refunds and the pending entry. Each
 * Task runs front-core through its engine, and the front's chain reads as arguments.
 */
import { WalletError } from "@obsidion/core/errors"
import type { RegistrationSchedule } from "@obsidion/core/types"
import type {
  AnchoredKey,
  IdentityView,
  PendingRegistrationRecord,
  QueryEntry,
  ReadonlyStore,
  RegistrationRecovery,
  RegistrationStage,
  RegistrationStore,
  Service,
  Session,
  SipaDeposit,
  SipaDeposits,
  Task,
  TransferScanDeps,
  WalletIdentity,
  currentRegistration,
  isRegistrationEscalated,
  loadRecords,
  selectPendingEntry,
  selectSipaDeposit,
  task,
  valueOf,
  within,
} from "@obsidion/front-core/headless"
import type { CatchUpDeps, CatchUpSession } from "../engine/registration/movedAccountCatchUp"
import {
  depositAdmitted,
  depositShown,
  expectsEarned,
  hasCustody,
  type AdmissionRules,
} from "./admission"
import { signedSchedule, signedWithoutSchedule, termsUnpriced } from "./registrationAsk"

type Fr = AnchoredKey["msk"]
type Hex = `0x${string}`

/** What a stage reads: the session's deposits and withdrawals. */
type StageReads = Pick<Session, "sipaDeposits" | "withdrawals">

/**
 * What the registration Tasks run of front-core, beside the admission rules they price by. Each
 * front passes its own, so this file loads none of front-core: Hermes cannot load it.
 */
export interface RegistrationEngine extends AdmissionRules {
  task: typeof task
  within: typeof within
  loadRecords: typeof loadRecords
  currentRegistration: typeof currentRegistration
  isRegistrationEscalated: typeof isRegistrationEscalated
  selectPendingEntry: typeof selectPendingEntry
  selectSipaDeposit: typeof selectSipaDeposit
  valueOf: typeof valueOf
  /** Where `record` stands, read off the account's deposits and burns; undefined while unread. */
  readRegistrationStage(
    own: StageReads,
    record: PendingRegistrationRecord,
  ): RegistrationStage | undefined
}

const FAST_MS = 5_000
const SLOW_MS = 45_000

/**
 * The delay to the next detection tick: fast while the user waits on a deposit that landed, slow
 * for a record the cadence cannot help, and never under the tick's own floor.
 */
export function detectionCadence(
  engine: RegistrationEngine,
  record: PendingRegistrationRecord | null,
  nextMs: number,
  now: number,
): number {
  const fast = record !== null && hasCustody(record) && !engine.isRegistrationEscalated(record, now)
  return Math.max(fast ? FAST_MS : SLOW_MS, nextMs)
}

/**
 * Carries the open registration to its close. No open record, no RPC: `reads` is started only
 * for one. A failed tick backs off.
 */
export function registrationDetection<D>(
  engine: RegistrationEngine,
  registrations: Pick<RegistrationStore, "view">,
  reads: () => Service<D>,
  now: () => number,
  tick: (deps: D) => Promise<{ nextMs: number }>,
): Task {
  return engine.task("registrationDetection", {
    needs: {},
    every: SLOW_MS,
    whenHidden: "pause",
    backoff: { baseMs: 30_000, maxMs: 300_000 },
    async run({ signal }) {
      const records = await engine.within(engine.loadRecords(registrations.view), "registrations", {
        signal,
      })
      if (!engine.currentRegistration(records)) return
      const deps = await reads().ready(signal)
      const ticked = tick(deps)
      const { nextMs } = await engine.within(ticked, "registrationDetection", { signal })
      const open = engine.currentRegistration(registrations.view.get().records)
      return { nextMs: detectionCadence(engine, open, nextMs, now()) }
    },
  })
}

/** Seeding runs once per session; it waits for the identity and the secret it derives under. */
const SEEDING = { every: "once", backoff: { baseMs: 60_000, maxMs: 3_600_000 } } as const

/** What a seeding task reads: the account's stores and key, and the page its chain reads take. */
type SeedingDeps = {
  sipaDeposits: Pick<SipaDeposits, "view" | "apply">
  registrations: Pick<RegistrationStore, "view">
  identity: ReadonlyStore<IdentityView>
  auth: { getSecretKey(): Promise<Fr | undefined> }
  page: Session["page"]
}

async function unlocked(engine: RegistrationEngine, own: SeedingDeps, signal: AbortSignal) {
  const identity = own.identity.get().value
  const secret = await engine.within(own.auth.getSecretKey(), "secret", { signal })
  if (!identity?.handle || !secret) throw new WalletError("wallet.notReady", "no name or secret")
  return { handle: identity.handle, address: identity.address as Hex, secret }
}

/**
 * Seeds every registration address this wallet's name can have, once its deposits replayed, so the
 * deposit sync watches the ones a fresh device has no record of. `seed` derives and seeds them.
 */
export function registrationRederive(
  engine: RegistrationEngine,
  needs: Pick<TransferScanDeps, "wallet">,
  own: SeedingDeps,
  seed: (
    page: Session["page"],
    networkId: string,
    secret: Fr,
    handle: string,
    l2Address: Hex,
    deposits: Pick<SipaDeposits, "apply">,
  ) => Promise<unknown>,
): Task {
  return engine.task("registrationRederive", {
    ...SEEDING,
    needs,
    after: { firstBalance: true, depositsReplayed: true, movesReplayed: true },
    async run({ wallet, signal }) {
      const { handle, address, secret } = await unlocked(engine, own, signal)
      const seeded = seed(own.page, wallet.networkId, secret, handle, address, own.sipaDeposits)
      await engine.within(seeded, "registrationRederive", { signal })
    },
  })
}

/** Seeds the claim inputs the account's registrations miss on this device, through `heal`. */
export function registrationHeal(
  engine: RegistrationEngine,
  needs: Pick<TransferScanDeps, "wallet">,
  own: SeedingDeps,
  heal: (own: SeedingDeps, page: Session["page"], networkId: string) => Promise<unknown>,
): Task {
  return engine.task("registrationHeal", {
    ...SEEDING,
    needs,
    after: { firstBalance: true },
    async run({ wallet, signal }) {
      await unlocked(engine, own, signal)
      const healed = heal(own, own.page, wallet.networkId)
      await engine.within(healed, "registrationHeal", { signal })
    },
  })
}

/** Remembers each refund the chain settled off the account's registration addresses. */
export function registrationRefunds(
  engine: RegistrationEngine,
  own: {
    registrations: Pick<RegistrationStore, "view">
    sipaDeposits: Pick<SipaDeposits, "view">
    recovery: Pick<RegistrationRecovery, "reconcile">
  },
): Task {
  return engine.task("registrationRefunds", {
    needs: {},
    every: 15_000,
    whenHidden: "pause",
    backoff: { baseMs: 15_000, maxMs: 300_000 },
    async run({ signal }) {
      const reconciled = Promise.all([
        engine.loadRecords(own.registrations.view),
        engine.loadRecords(own.sipaDeposits.view),
      ]).then(([records]) => Promise.all(records.map((r) => own.recovery.reconcile(r))))
      await engine.within(reconciled, "registrationRefunds", { signal })
    },
  })
}

/** What the pending entry reads beside the record: its stage's reads, the prices and refunds. */
export type EntryReads = StageReads & {
  sweepFee: QueryEntry<bigint>
  registrationSchedule: QueryEntry<RegistrationSchedule | null>
  registrationRecovery: Pick<RegistrationRecovery, "refunded">
}

/** `selectPendingEntry` over the record's own facts. `linkFunds` says a link on this tab pays it. */
export function pendingEntry(
  engine: RegistrationEngine,
  own: EntryReads,
  record: PendingRegistrationRecord,
  nowMs: number,
  linkFunds: (record: PendingRegistrationRecord) => boolean,
) {
  const terms = record.terms ?? null
  const deposit = engine.selectSipaDeposit(own.sipaDeposits.view.get(), record.sipaAddress)
  const earned = expectsEarned(record)
  // A stored record without a signed schedule is no quote, so it waives nothing on its own.
  const signedWaiver = terms?.fee !== undefined ? terms.feeWaived === true : undefined
  return engine.selectPendingEntry({
    record,
    terms,
    stage: engine.readRegistrationStage(own, record),
    paylinkStashed: linkFunds(record),
    depositAdmitted: depositAdmitted(engine, record, deposit),
    refunded: own.registrationRecovery.refunded(record),
    depositSeen: depositShown(engine, deposit),
    shown: depositShown(engine, deposit),
    sweepFee: engine.valueOf(own.sweepFee),
    expectedEarned: earned,
    feeWaived: !termsUnpriced(terms) && (signedWaiver ?? earned),
    signedQuote: signedSchedule(terms),
    // A stamped record carries deadline 0: no deadline known, which is not a lapsed one.
    claimDeadline: terms?.deadline || undefined,
    registrationsPaused:
      signedWithoutSchedule(terms) && engine.valueOf(own.registrationSchedule) === null,
    earnedAsk: engine.askedTotal("earned_tag"),
    nowMs,
  })
}

/**
 * Settles the open registration's tag once its address is the one it settles on, and so owes the
 * address's broadcast, whatever surface shows it. It writes the ledger only: the broadcasts task
 * proves, after the first balance and never over the user's own transaction.
 */
export function registrationEntry(
  engine: RegistrationEngine,
  own: EntryReads & {
    registrations: Pick<RegistrationStore, "view">
    linkFunds(record: PendingRegistrationRecord): boolean
    now(): number
    confirmTag(record: PendingRegistrationRecord): Promise<void>
  },
): Task {
  return engine.task("registrationEntry", {
    needs: {},
    every: 5_000,
    whenHidden: "pause",
    backoff: { baseMs: 5_000, maxMs: 60_000 },
    async run({ signal }) {
      const records = await engine.within(
        engine.loadRecords(own.registrations.view),
        "registrations",
        { signal },
      )
      const record = engine.currentRegistration(records)
      if (!record || record.tagConfirmed === true) return
      // Only an earned tag's refund reads the sweep fee; only an unsigned quote reads the schedule.
      const prices: QueryEntry<unknown>[] = []
      if (expectsEarned(record)) prices.push(own.sweepFee)
      if (signedWithoutSchedule(record.terms)) prices.push(own.registrationSchedule)
      await Promise.all(prices.map((r) => r.read(signal)))
      if (!pendingEntry(engine, own, record, own.now(), own.linkFunds).settles) return
      await engine.within(own.confirmTag(record), "registrationEntry", { signal })
    },
  })
}

/** The newest record when confirmed, funded or admitted; a recovery close names another tag. */
export function settledRegistration(
  engine: RegistrationEngine,
  records: readonly PendingRegistrationRecord[],
  deposits: readonly SipaDeposit[],
): PendingRegistrationRecord | null {
  const newest = records.reduce<PendingRegistrationRecord | null>(
    (a, r) => (!a || r.startTime > a.startTime ? r : a),
    null,
  )
  if (!newest || newest.notice?.recovery) return null
  const deposit = engine.selectSipaDeposit({ records: deposits }, newest.sipaAddress)
  const settled = newest.phase === "confirmed" || newest.phase === "funded"
  return settled || depositAdmitted(engine, newest, deposit) ? newest : null
}

/**
 * Enters the wallet on a settled registration: the identity names its tag, and the screens move
 * on from it. A signed-out session keeps no key, so it enters nothing.
 */
export function registrationIdentity(
  engine: RegistrationEngine,
  own: {
    registrations: Pick<RegistrationStore, "view">
    sipaDeposits: Pick<SipaDeposits, "view">
    identity: ReadonlyStore<IdentityView>
    signedIn(): boolean
    save(identity: WalletIdentity): Promise<void>
    now(): number
  },
): Task {
  return engine.task("registrationIdentity", {
    needs: {},
    every: 5_000,
    whenHidden: "pause",
    backoff: { baseMs: 5_000, maxMs: 60_000 },
    async run({ signal }) {
      const { registrations, sipaDeposits } = own
      const read = Promise.all([
        engine.loadRecords(registrations.view),
        engine.loadRecords(sipaDeposits.view),
      ])
      const record = settledRegistration(
        engine,
        ...(await engine.within(read, "registrations", { signal })),
      )
      const identity = own.identity.get()
      if (!record || !identity.loaded || identity.failed || !own.signedIn()) return
      if (identity.value?.handle === record.tag) return
      const saved = own.save({
        handle: record.tag,
        address: record.l2Address,
        claimedAt: own.now(),
        ...(record.phase === "confirmed" ? {} : { pending: true }),
      })
      await engine.within(saved, "registrationIdentity", { signal })
    },
  })
}

/**
 * The session a front runs the moved-account catch-up over, which it names here by declaration
 * merging; one it leaves unnamed falls back to what the catch-up reads of it.
 */
export interface RegistrationTerms {}

type FrontSession = RegistrationTerms extends { session: infer S extends CatchUpSession }
  ? S
  : CatchUpSession

/**
 * What the registration domain runs of front-core, core and the front it runs in: the Tasks'
 * engine, the quote's figures, and the moved-account catch-up's reads and writes. A front builds
 * one at its composition point and hangs it on its page.
 */
export interface RegistrationDeps extends RegistrationEngine {
  catchUp: CatchUpDeps<FrontSession>
}
