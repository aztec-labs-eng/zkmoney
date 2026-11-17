// The account's registration on the page: front-core's registration Tasks carry the tag the
// sign-up claimed to its close, over the account's records, and the slice the deposit sheet and
// the pending notices draw.
import type { Pace } from "@obsidion/core/cadence"
import { toFailure, WalletError } from "@obsidion/core/errors"
import type { RegistrationSchedule } from "@obsidion/core/types"
import {
  admissionFloor,
  broadcastJob,
  buildDetectionDeps,
  createRegistrationRecovery,
  currentRegistration,
  depositAdmitted,
  depositOwed,
  depositShown,
  derived,
  isTerminalRegistrationPhase,
  keyedService,
  liveStore,
  loadRecords,
  memoryStore,
  oweRegistrationBroadcast,
  quotedRegistrationKind,
  readRegistrationStage,
  refundedEntry,
  registrationAddressPublished,
  registrationPricing,
  registrationQuote,
  registrationTasks,
  retryPricing,
  runDetectionTick,
  scheduleForRecord,
  selectSipaDeposit,
  settledRegistration,
  signedWithoutSchedule,
  stageIdentity,
  type Database,
  type DetectionDeps,
  type FundingBurn,
  type Identity,
  type Loaded,
  type NameClaims,
  type PendingRegistrationRecord,
  type PricingReads,
  type QueryFactory,
  type ReadonlyStore,
  type RegistrationAsks,
  type RegistrationPage,
  type RegistrationPayloads,
  type RegistrationStore,
  type SipaDeposits,
  type Task,
  type Turn,
} from "@obsidion/front-core"
import type { Address, PublicClient } from "viem"
import type { EngineRegistration, RegistrationAction, RegistrationStage } from "../protocol"
import { addressBroadcastOf } from "./deposit"
import { ASK_DECIMALS } from "./signup"

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

const amount = (atomic: bigint) => ({ atomic: atomic.toString(), decimals: ASK_DECIMALS })

/** The wallet's newest registration, closed ones too. */
const newestOf = (records: readonly PendingRegistrationRecord[], address: string) =>
  records
    .filter((r) => same(r.l2Address, address))
    .reduce<PendingRegistrationRecord | null>(
      (a, r) => (!a || r.startTime > a.startTime ? r : a),
      null,
    )

/** `entry` while `gate` holds, else undefined: a Query is read only while something needs it. */
function gated<T>(gate: ReadonlyStore<boolean>, entry: ReadonlyStore<T>) {
  return liveStore<T | undefined>(undefined, {
    whileSubscribed(set) {
      let follows = () => {}
      const follow = () => {
        follows()
        follows = gate.get() ? entry.subscribe(() => set(entry.get())) : () => {}
        set(gate.get() ? entry.get() : undefined)
      }
      const stop = gate.subscribe(follow)
      follow()
      return () => {
        stop()
        follows()
      }
    },
  })
}

export interface RegistrationDeps {
  /** The page's Database, which holds the account's records under `prefix`. */
  database: Database
  prefix: string
  /** The account's L2 address. */
  address: string
  registrations: RegistrationStore
  sipaDeposits: SipaDeposits
  nameClaims: NameClaims
  identity: Identity
  /** The one turn the sign-up's claim and every detection tick take. */
  turn: Turn
  /** The claim server and the deployment's registration env. */
  page: RegistrationPage
  pace: Pick<Pace, "gateMs">
  /** The sweep fee and the deployment's schedule, read on Ethereum. */
  prices: PricingReads
  l1(): PublicClient
  query: QueryFactory
  asks: RegistrationAsks
  now: () => number
  /** A token's decimals on Ethereum, for a refund that moved it. */
  decimalsOf(token: Address): Promise<number>
  /** Hears each schedule the deployment's read returns. */
  reportShortAsk(schedule: RegistrationSchedule): void
  /** The payloads the sign-up's claim signed, which a forced detection tick adds to. */
  payloads: RegistrationPayloads
  /** Runs the account's broadcasts Task, for an address that just came to owe its broadcast. */
  wakeBroadcasts(): void
}

/** What the account's actions wait on while its tag is claimed. */
export interface RegistrationGates {
  /** The tag is not the account's on Ethereum yet, or the records are not read yet or cannot be. */
  claimPending: boolean
  /** The registration's deposit is owed. */
  depositOwed: boolean
}

/** Stages past the tag's claim: the tag is the account's, or the registration closed without it. */
const CLAIMED: ReadonlySet<RegistrationStage | undefined> = new Set([
  "crediting",
  "registered",
  "failed",
])

export interface AccountRegistration {
  /** What carries the registration, for the page's runtime. */
  tasks: Task[]
  state: ReadonlyStore<EngineRegistration | undefined>
  /** The slice's stage as the web wallet's `claimPendingOf` and `depositOwedOf` read it. */
  gates: ReadonlyStore<RegistrationGates>
  /** `wake` runs one of `tasks` now. */
  act(action: RegistrationAction, wake: (task: Task) => Promise<void>): Promise<null>
}

export interface OpenedRegistration extends AccountRegistration {
  /** What a registration's broadcast rebuild reads: the detection's own deps, with its close. */
  resumeDeps(): Promise<DetectionDeps>
}

export function openRegistration(deps: RegistrationDeps): OpenedRegistration {
  const { registrations, sipaDeposits, identity, asks, address } = deps
  const reads = keyedService<[], DetectionDeps>("registrationReads", { retry: "manual" }, () =>
    buildDetectionDeps({
      registrations,
      sipaDeposits,
      nameClaims: deps.nameClaims,
      identity,
      namespace: { prefix: deps.prefix },
      database: deps.database,
      page: { chain: deps.page.chain, pace: deps.pace, registrationTurn: deps.turn },
      // The sign-up holds its grant in memory, and its claim spent it.
      signup: { grantToken: () => undefined, clearGrant: () => undefined },
      oweRegistrationBroadcast: (record, owed) =>
        oweRegistrationBroadcast(
          { registrationPayloads: deps.payloads, sipaDeposits },
          deps.wakeBroadcasts,
          record,
          owed,
        ),
    }),
  )
  const pricing = registrationPricing(deps.query, deps.prices, deps.reportShortAsk)
  const recovery = createRegistrationRecovery({
    registrations,
    sipaDeposits,
    l1: deps.l1,
    // The app sends no refund, so a refund it reads moved the registration's token alone.
    fundingTokens: async (fee) => [fee],
    decimalsOf: deps.decimalsOf,
    admissionFloor: (record) => admissionFloor(record, asks),
    entryFor: (record, refund) => refundedEntry(record, refund, asks),
    heal: () =>
      Promise.reject(new WalletError("invariant", "a sign-up in the app sends no refund")),
  })
  // The app has no link sign-up, so no burn funds the address.
  const burns = memoryStore<Loaded<FundingBurn>>({ records: [], hydrated: true })
  const reached = { sipaDeposits, withdrawals: { list: burns.readonly } }
  const tasks = registrationTasks({
    ...pricing,
    ...reached,
    registrations,
    identity,
    asks,
    reads,
    registrationRecovery: recovery,
    now: deps.now,
    // The page holds the account's key for as long as the account is open on it.
    signedIn: () => true,
    save: (named) => deps.database.write(async (w) => stageIdentity(w, deps.prefix, named)),
    linkFunds: () => false,
    confirmTag: async (record) => {
      await registrations.confirmTag(record.sipaAddress)
      deps.wakeBroadcasts()
    },
    // The sign-up's own records hold its claim inputs, so the page seeds none.
    seeding: null,
  })

  const failure = memoryStore<unknown>(undefined)
  /** The deployment's schedule, read only while the open record's claim was signed without one. */
  const chainSchedule = gated(
    derived([registrations.view], ({ records }) => {
      const open = currentRegistration(records, address)
      return open !== null && signedWithoutSchedule(open.terms)
    }),
    pricing.registrationSchedule,
  )
  const state = derived(
    [registrations.view, sipaDeposits.view, chainSchedule, failure],
    (view, deposits, schedule, failed): EngineRegistration | undefined => {
      const record = view.loaded && !view.failed ? newestOf(view.records, address) : null
      if (!record) return undefined
      const stage = readRegistrationStage(reached, record)
      const deposit = selectSipaDeposit(deposits, record.sipaAddress)
      const terms = record.terms ?? null
      const unsigned = signedWithoutSchedule(terms)
      const chain = schedule?.status === "ready" ? schedule.value : undefined
      // Until the deployment's schedule is read, an unsigned claim has no price to ask, and a
      // deployment that prices no registration a sweep could take has nothing to ask for.
      const priced = !unsigned || (chain !== undefined && chain !== null)
      const owed =
        stage !== undefined && depositOwed(stage) && !depositAdmitted(record, deposit, asks)
      const quoted = scheduleForRecord(
        terms,
        unsigned ? chain ?? undefined : undefined,
        BigInt(record.fee),
      )
      const { total } = registrationQuote(
        quoted,
        quotedRegistrationKind(terms?.feeWaived, quoted, asks),
        asks,
      )
      const received = depositShown(deposit)
      const job = broadcastJob(deposits.records, record.sipaAddress)
      return {
        tag: record.tag,
        ...(stage && { stage }),
        ...(owed &&
          priced && {
            ask: {
              total: amount(total),
              received: amount(received),
              due: amount(total > received ? total - received : 0n),
            },
          }),
        ...(!isTerminalRegistrationPhase(record.phase) && {
          address: {
            address: record.sipaAddress,
            // A record published before its deposit record owed broadcasts has no job.
            broadcast: job
              ? addressBroadcastOf(job)
              : { state: registrationAddressPublished(record) ? "landed" : "queued" },
          },
        }),
        // A stamped record carries deadline 0: no deadline is known.
        ...(terms?.deadline && { reservedUntil: terms.deadline * 1000 }),
        paused: unsigned && chain === null,
        settled:
          settledRegistration(view.records, deposits.records, asks)?.sipaAddress ===
          record.sipaAddress,
        ...(failed !== undefined && { failure: toFailure(failed) }),
      }
    },
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  )

  const gates = derived(
    [registrations.view, state],
    (view, slice): RegistrationGates => ({
      claimPending:
        !view.loaded || view.failed || (slice !== undefined && !CLAIMED.has(slice.stage)),
      depositOwed: slice?.stage !== undefined && depositOwed(slice.stage),
    }),
    (a, b) => a.claimPending === b.claimPending && a.depositOwed === b.depositOwed,
  )

  return {
    tasks: [tasks.detection, tasks.identity, tasks.refunds, tasks.entry],
    state,
    resumeDeps: () => reads().ready(),
    gates,
    async act({ action }, wake) {
      if (action !== "checkAgain")
        throw new WalletError("invariant", `no registration action named ${String(action)}`)
      failure.set(undefined)
      retryPricing(pricing)
      try {
        const open = currentRegistration(await loadRecords(registrations.view), address)
        if (open) await runDetectionTick(await reads().ready())
      } catch (e) {
        failure.set(e)
        throw e
      }
      // What the tick read moves the entry, the refunds and the account's name now.
      await Promise.all([tasks.entry, tasks.refunds, tasks.identity].map(wake))
      return null
    },
  }
}
