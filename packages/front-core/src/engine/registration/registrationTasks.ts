/**
 * A registration's background work, the same on every front: detection, seeding, refunds, the
 * pending entry and the identity a settled registration enters with.
 */
import { WalletError } from "@obsidion/core/errors"
import type { ObsidionWallet } from "@obsidion/sdk"
import type { Hex, PublicClient } from "viem"
import { depositAdmitted, depositShown, expectsEarned } from "../../core/registration/admission"
import {
  signedSchedule,
  signedWithoutSchedule,
  termsUnpriced,
  type RegistrationAsks,
} from "../../core/registration/registrationAsk"
import {
  healRegistrationDeposits,
  type RegistrationSeedStores,
} from "../../core/registration/registrationDepositSeed"
import { runDetectionTick, type DetectionDeps } from "../../core/registration/registrationDetection"
import type { RegistrationPricing } from "../../core/registration/registrationPricing"
import { hasCustody } from "../../core/registration/registrationRecords"
import {
  registrationCandidates,
  seedRegistrationCandidates,
  type RederivePage,
} from "../../core/registration/registrationRederive"
import {
  readRegistrationStage,
  type StageReads,
} from "../../core/registration/registrationStageReads"
import type { RegistrationRecovery } from "../../oxide/registrationRefunds"
import type { IdentityView, WalletIdentity } from "../account/identity"
import { selectPendingEntry } from "./pendingEntry"
import { loadRecords } from "../store/persistentStore"
import type { QueryEntry } from "../runtime/query"
import { isRegistrationEscalated, type PendingRegistrationRecord } from "./registrationRecord"
import { currentRegistration, type RegistrationStore } from "./registrations"
import { task, within, type Task } from "../runtime/runtime"
import { valueOf, type Service } from "../runtime/service"
import { selectSipaDeposit, type SipaDeposit, type SipaDeposits } from "../deposits/sipaDeposits"
import type { ReadonlyStore } from "../store/store"

const FAST_MS = 5_000
const SLOW_MS = 45_000

/**
 * The delay to the next detection tick: fast while the user waits on a deposit that landed, slow
 * for a record the cadence cannot help, and never under the tick's own floor.
 */
export function detectionCadence(
  record: PendingRegistrationRecord | null,
  nextMs: number,
  now: number,
): number {
  const fast = record !== null && hasCustody(record) && !isRegistrationEscalated(record, now)
  return Math.max(fast ? FAST_MS : SLOW_MS, nextMs)
}

/**
 * Carries the open registration to its close. No open record, no RPC: `reads` is started only
 * for one. A failed tick backs off.
 */
export function registrationDetection(
  registrations: Pick<RegistrationStore, "view">,
  reads: () => Service<DetectionDeps>,
  now: () => number,
  tick?: typeof runDetectionTick,
): Task {
  return task("registrationDetection", {
    needs: {},
    every: SLOW_MS,
    whenHidden: "pause",
    backoff: { baseMs: 30_000, maxMs: 300_000 },
    async run({ signal }) {
      const records = await within(loadRecords(registrations.view), "registrations", { signal })
      if (!currentRegistration(records)) return
      const deps = await reads().ready(signal)
      const ticked = (tick ?? runDetectionTick)(deps)
      const { nextMs } = await within(ticked, "registrationDetection", { signal })
      const open = currentRegistration(registrations.view.get().records)
      return { nextMs: detectionCadence(open, nextMs, now()) }
    },
  })
}

/** Seeding runs once per session; it waits for the identity and the secret it derives under. */
const SEEDING = { every: "once", backoff: { baseMs: 60_000, maxMs: 3_600_000 } } as const

/** What a seeding task reads: the account's stores and key, the page, and an L1 multicall client. */
export type SeedingDeps = RegistrationSeedStores & {
  page: RederivePage
  multicallClient(): PublicClient
}

async function unlocked(own: RegistrationSeedStores, signal: AbortSignal) {
  const identity = own.identity.get().value
  const secret = await within(own.auth.getSecretKey(), "secret", { signal })
  if (!identity?.handle || !secret) throw new WalletError("wallet.notReady", "no name or secret")
  return { handle: identity.handle, address: identity.address as Hex, secret }
}

/**
 * Seeds every registration address this wallet's name can have, once its deposits replayed, so the
 * deposit sync watches the ones a fresh device has no record of.
 */
export function registrationRederive(
  needs: { wallet: Service<ObsidionWallet> },
  own: SeedingDeps,
  candidates?: typeof registrationCandidates,
): Task {
  return task("registrationRederive", {
    ...SEEDING,
    needs,
    after: { firstBalance: true, depositsReplayed: true, movesReplayed: true },
    async run({ wallet, signal }) {
      const { handle, address, secret } = await unlocked(own, signal)
      const seeded = (candidates ?? registrationCandidates)(
        own.page,
        wallet.networkId,
        secret,
        handle,
        address,
        own.sipaDeposits,
        own.multicallClient(),
      ).then((c) => seedRegistrationCandidates(c))
      await within(seeded, "registrationRederive", { signal })
    },
  })
}

/** Seeds the claim inputs the account's registrations miss on this device. */
export function registrationHeal(
  needs: { wallet: Service<ObsidionWallet> },
  own: SeedingDeps,
  heal?: typeof healRegistrationDeposits,
): Task {
  return task("registrationHeal", {
    ...SEEDING,
    needs,
    after: { firstBalance: true },
    async run({ wallet, signal }) {
      await unlocked(own, signal)
      const healed = (heal ?? healRegistrationDeposits)(own, own.page, wallet.networkId)
      await within(healed, "registrationHeal", { signal })
    },
  })
}

/** Remembers each refund the chain settled off the account's registration addresses. */
export function registrationRefunds(own: {
  registrations: Pick<RegistrationStore, "view">
  sipaDeposits: Pick<SipaDeposits, "view">
  recovery: Pick<RegistrationRecovery, "reconcile">
}): Task {
  return task("registrationRefunds", {
    needs: {},
    every: 15_000,
    whenHidden: "pause",
    backoff: { baseMs: 15_000, maxMs: 300_000 },
    async run({ signal }) {
      const reconciled = Promise.all([
        loadRecords(own.registrations.view),
        loadRecords(own.sipaDeposits.view),
      ]).then(([records]) => Promise.all(records.map((r) => own.recovery.reconcile(r))))
      await within(reconciled, "registrationRefunds", { signal })
    },
  })
}

/** What the pending entry reads beside the record. */
export type EntryReads = StageReads &
  RegistrationPricing & { registrationRecovery: Pick<RegistrationRecovery, "refunded"> }

/**
 * `selectPendingEntry` over the record's own facts and the front's deposit asks. `linkFunds` says a
 * link on this page pays it.
 */
export function pendingEntry(
  own: EntryReads,
  record: PendingRegistrationRecord,
  nowMs: number,
  linkFunds: (record: PendingRegistrationRecord) => boolean,
  asks: RegistrationAsks,
) {
  const terms = record.terms ?? null
  const deposit = selectSipaDeposit(own.sipaDeposits.view.get(), record.sipaAddress)
  const earned = expectsEarned(record)
  // A stored record without a signed schedule is no quote, so it waives nothing on its own.
  const signedWaiver = terms?.fee !== undefined ? terms.feeWaived === true : undefined
  return selectPendingEntry({
    record,
    terms,
    stage: readRegistrationStage(own, record),
    paylinkStashed: linkFunds(record),
    depositAdmitted: depositAdmitted(record, deposit, asks),
    refunded: own.registrationRecovery.refunded(record),
    depositSeen: depositShown(deposit),
    shown: depositShown(deposit),
    sweepFee: valueOf(own.sweepFee),
    expectedEarned: earned,
    feeWaived: !termsUnpriced(terms) && (signedWaiver ?? earned),
    signedQuote: signedSchedule(terms),
    // A stamped record carries deadline 0: no deadline known, which is not a lapsed one.
    claimDeadline: terms?.deadline || undefined,
    registrationsPaused: signedWithoutSchedule(terms) && valueOf(own.registrationSchedule) === null,
    earnedAsk: asks.earned_tag,
    nowMs,
  })
}

/**
 * Settles the open registration's tag once its address is the one it settles on, and so owes the
 * address's broadcast, whatever surface shows it. It writes the ledger only: the broadcasts task
 * proves, after the first balance and never over the user's own transaction.
 */
export function registrationEntry(
  own: EntryReads & {
    registrations: Pick<RegistrationStore, "view">
    asks: RegistrationAsks
    now: () => number
    linkFunds(record: PendingRegistrationRecord): boolean
    confirmTag(record: PendingRegistrationRecord): Promise<void>
  },
): Task {
  return task("registrationEntry", {
    needs: {},
    every: 5_000,
    whenHidden: "pause",
    backoff: { baseMs: 5_000, maxMs: 60_000 },
    async run({ signal }) {
      const records = await within(loadRecords(own.registrations.view), "registrations", { signal })
      const record = currentRegistration(records)
      if (!record || record.tagConfirmed === true) return
      // Only an earned tag's refund reads the sweep fee; only an unsigned quote reads the schedule.
      const prices: QueryEntry<unknown>[] = []
      if (expectsEarned(record)) prices.push(own.sweepFee)
      if (signedWithoutSchedule(record.terms)) prices.push(own.registrationSchedule)
      await Promise.all(prices.map((r) => r.read(signal)))
      if (!pendingEntry(own, record, own.now(), own.linkFunds, own.asks).settles) return
      await within(own.confirmTag(record), "registrationEntry", { signal })
    },
  })
}

/** The newest record when confirmed, funded or admitted; a recovery close names another tag. */
export function settledRegistration(
  records: readonly PendingRegistrationRecord[],
  deposits: readonly SipaDeposit[],
  asks: RegistrationAsks,
): PendingRegistrationRecord | null {
  const newest = records.reduce<PendingRegistrationRecord | null>(
    (a, r) => (!a || r.startTime > a.startTime ? r : a),
    null,
  )
  if (!newest || newest.notice?.recovery) return null
  const deposit = selectSipaDeposit({ records: deposits }, newest.sipaAddress)
  const settled = newest.phase === "confirmed" || newest.phase === "funded"
  return settled || depositAdmitted(newest, deposit, asks) ? newest : null
}

/**
 * Enters the wallet on a settled registration: the identity names its tag, and the screens move
 * on from it. A signed-out session keeps no key, so it enters nothing.
 */
export function registrationIdentity(own: {
  registrations: Pick<RegistrationStore, "view">
  sipaDeposits: Pick<SipaDeposits, "view">
  identity: ReadonlyStore<IdentityView>
  asks: RegistrationAsks
  now: () => number
  signedIn(): boolean
  save(identity: WalletIdentity): Promise<void>
}): Task {
  return task("registrationIdentity", {
    needs: {},
    every: 5_000,
    whenHidden: "pause",
    backoff: { baseMs: 5_000, maxMs: 60_000 },
    async run({ signal }) {
      const { registrations, sipaDeposits } = own
      const read = Promise.all([loadRecords(registrations.view), loadRecords(sipaDeposits.view)])
      const [records, deposits] = await within(read, "registrations", { signal })
      const record = settledRegistration(records, deposits, own.asks)
      const identity = own.identity.get()
      if (!record || !identity.loaded || identity.failed || !own.signedIn()) return
      if (identity.value?.handle === record.tag) return
      const saved = own.save({
        handle: record.tag,
        address: record.l2Address,
        claimedAt: own.now(),
        ...(record.phase === "confirmed" ? {} : { pending: true }),
      })
      await within(saved, "registrationIdentity", { signal })
    },
  })
}

/** What a session's registration Tasks read and write. */
export interface RegistrationTasksDeps extends EntryReads {
  registrations: Pick<RegistrationStore, "view">
  identity: ReadonlyStore<IdentityView>
  asks: RegistrationAsks
  /** The detection deps, started only while a record is open. */
  reads: () => Service<DetectionDeps>
  /** The front's detection tick, when it runs its own around front-core's. */
  tick?: typeof runDetectionTick
  registrationRecovery: Pick<RegistrationRecovery, "refunded" | "reconcile">
  now: () => number
  /** Whether the session holds the account's key, so a settled registration may enter it. */
  signedIn(): boolean
  save(identity: WalletIdentity): Promise<void>
  linkFunds(record: PendingRegistrationRecord): boolean
  /** The user keeps the tag: the write that confirms it owes the address's broadcast. */
  confirmTag(record: PendingRegistrationRecord): Promise<void>
  /** The account's seeding; a session with no account seeds nothing. */
  seeding: { wallet: Service<ObsidionWallet>; own: SeedingDeps } | null
}

/** A session's registration Tasks, the seeding ones only for a session with an account. */
export function registrationTasks(deps: RegistrationTasksDeps) {
  const { seeding } = deps
  return {
    detection: registrationDetection(deps.registrations, deps.reads, deps.now, deps.tick),
    identity: registrationIdentity(deps),
    refunds: registrationRefunds({ ...deps, recovery: deps.registrationRecovery }),
    entry: registrationEntry(deps),
    seeding: seeding
      ? [
          registrationRederive({ wallet: seeding.wallet }, seeding.own),
          registrationHeal({ wallet: seeding.wallet }, seeding.own),
        ]
      : [],
  }
}
