/**
 * The mock Earn rail: an `EarnService` that walks the stake and exit ladders on a clock and moves
 * no funds. Every move is a record in its own `RecordStorage`; its phase, stage and hashes are
 * derived from `startTime` against the profile's timeline on each 1 s tick and at every phase edge,
 * so a reload resumes mid-phase and fake timers advance it. Scripts park a move (`holdAt`), stretch a phase
 * (`extraMs`) or end it early (`outcome`); nothing else is stored. The position is replayed from
 * the claimed moves, so a reorg demotion drops it on its own. Home is never debited:
 * `capabilities.movesFunds` is false.
 */
import type { Address, Hex } from "viem"
import type { IStorageAdapter } from "../../storages/adapter"
import { RecordStorage } from "../bridge/RecordStorage"
import { EARN_TERMINAL_PHASES } from "./types"
import type {
  EarnActionOptions,
  EarnCapabilities,
  EarnDurationStep,
  EarnExitOptions,
  EarnExitStage,
  EarnFees,
  EarnHealth,
  EarnLimitCheck,
  EarnMove,
  EarnMoveExit,
  EarnMoveHashes,
  EarnMoveKind,
  EarnMovePhase,
  EarnPosition,
  EarnQuote,
  EarnService,
  EarnSnapshot,
  EarnStage,
  EarnToken,
} from "./types"
import {
  EARN_MOCK_APY,
  EARN_MOCK_FEES,
  EARN_MOCK_STAGES,
  EARN_MOCK_TIMELINES,
} from "./mockProfiles"
import type { EarnMockProfile } from "./mockProfiles"
import { daiToShares, sharesToDai, ssrFromApy } from "./earnMath"
import {
  EARN_CREDIT_DELAYED_MS,
  EARN_RELEASE_DELAYED_MS,
  EARN_ESCROW_STUCK_MS,
} from "./earnMoveView"
import type { EarnMoveViewOptions } from "./earnMoveView"
import { earnSteps } from "./earnSteps"

export const EARN_MOCK_STORAGE_KEY = "@obsidion/earn/mock-records"

export interface MockEarnOptions {
  profile: EarnMockProfile
  /** The real Home figure, so a stake's `maxAtomic` and the overspend check are honest. */
  homeBalanceAtomic: () => bigint | null
  /** Read at quote time; the panel and scripts may change it while the page lives. */
  connectedL1Address?: () => string | undefined
  now?: () => number
}

export interface MockEarnService extends EarnService {
  setProfile(profile: EarnMockProfile): void
  getProfile(): EarnMockProfile
  /** Drop every move. The `seeded` script's stake comes back on the next load. */
  reset(): Promise<void>
  /** A claimed $1,000 stake with the requested number of completed earning days. */
  seed(days?: number): Promise<void>
  /** The delayed/stuck clocks and expected phase times on this profile's scale, for `useEarn`. */
  viewOptions(): EarnMoveViewOptions
}

/** The persisted move: strings at rest, bigint through the port. */
export interface MockEarnRecord {
  id: string
  kind: EarnMoveKind
  startTime: number
  inputAtomic: string
  inputSymbol: string
  inputDecimals: number
  fees: { releaseTip: string; portalCut: string; escrowTip?: string; total: string }
  arrival: { daiNetAtomic: string; sharesAtomic: string; sharePriceAtomic: string }
  recipient: Address
  operationId?: string
  /** Ms a phase runs past the timeline: a released hold, the reorg demotion. */
  extraMs?: Partial<Record<EarnMovePhase, number>>
  /** Where a script parks the move until an exit lets it go. */
  holdAt?: EarnMovePhase
  /** A scripted end in place of the timeline's. */
  outcome?: { phase: "failed" | "recovered" | "paid"; at: number }
  /** Hashes the user's own exits produced; the rest derive from the id. */
  hashes: Pick<EarnMoveHashes, "finalize" | "escrowRun" | "recovery">
  recoveryTarget?: Address
  checkAgainPresses?: number
  reorgEpoch?: number
}

/** Compatibility for browser-local demos saved before escrow terminology. */
function normalizeMockRecord(record: MockEarnRecord): MockEarnRecord {
  const legacy = record as unknown as {
    fees: { exitTip?: string; exitCut?: string; arrivalFee?: string }
    holdAt?: string
    extraMs?: { sweeping?: number }
    hashes: { sweep?: Hex }
  }
  const { exitTip, exitCut, arrivalFee, ...fees } = { ...record.fees, ...legacy.fees }
  const { sweeping, ...extraMs } = { ...record.extraMs, ...legacy.extraMs }
  const { sweep, ...hashes } = { ...record.hashes, ...legacy.hashes }
  return {
    ...record,
    fees: {
      ...fees,
      releaseTip: record.fees.releaseTip ?? exitTip!,
      portalCut: record.fees.portalCut ?? exitCut!,
      ...(record.fees.escrowTip !== undefined || arrivalFee !== undefined
        ? { escrowTip: record.fees.escrowTip ?? arrivalFee }
        : {}),
    },
    holdAt: legacy.holdAt === "sweeping" ? "executingEscrow" : record.holdAt,
    ...(record.extraMs
      ? {
          extraMs: {
            ...extraMs,
            ...(sweeping === undefined
              ? {}
              : { executingEscrow: extraMs.executingEscrow ?? sweeping }),
          },
        }
      : {}),
    hashes: { ...hashes, ...(sweep === undefined ? {} : { escrowRun: hashes.escrowRun ?? sweep }) },
  }
}

const DAI = 10n ** 18n
const SECOND = 1000
const HOUR = 60 * 60 * SECOND
const MS_PER_YEAR = 365.25 * 24 * HOUR

const TICK_MS = SECOND
const READ_EVERY_MS = 20 * SECOND
const REORG_MS = 30 * SECOND
const EXIT_STAGE_MS = SECOND
const CAPACITY_REFILL_MS = 6 * HOUR

const FLOOR_ATOMIC = DAI
const PUBLIC_LIMIT_ATOMIC = 2500n * DAI
const PROTOCOL_CEILING_SHARES = 10_000n * DAI
const CAPACITY_ATOMIC = 48_250n * DAI
const CAPACITY_SHORT_ATOMIC = 400n * DAI
const SEED_STAKE_ATOMIC = 1000n * DAI

/** Share price: $1.05 on 1 Jan 2026, compounding at the mock APY from there. */
const PRICE_EPOCH = Date.UTC(2026, 0, 1)
const PRICE_AT_EPOCH = 1.05

const TOKEN: EarnToken = { l2Address: `0x${"5a".repeat(32)}`, symbol: "zk-sUSDS", decimals: 18 }
const DAI_SYMBOL = "DAI"

const INTERRUPTED: Readonly<Record<EarnMoveKind, string>> = {
  "stake": "This move was interrupted before it finished. The amount is still in Home.",
  "exit-l2": "This move was interrupted before it finished. The amount is still in Earn.",
  "exit-l1": "This move was interrupted before it finished. The amount is still in Earn.",
}

/** The phases a move passes through before its natural end. */
const DEPOSIT_LADDER: readonly EarnMovePhase[] = [
  "submitting",
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
  "released",
  "executingEscrow",
  "pendingClaim",
]
const PAYOUT_LADDER: readonly EarnMovePhase[] = [
  "submitting",
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
]

/**
 * Rungs a scripted end can have behind it: a failure strikes pre-mine, a recovery follows the
 * release, a raw payout stands in for the finalize. Caps what `locate` counts, so an instant
 * timeline does not hang every hash on a move that never got that far.
 */
const OUTCOME_RUNGS: Readonly<Record<NonNullable<MockEarnRecord["outcome"]>["phase"], number>> = {
  failed: 0,
  recovered: 5,
  paid: 4,
}

function ladderFor(kind: EarnMoveKind): { ladder: readonly EarnMovePhase[]; end: EarnMovePhase } {
  return kind === "exit-l1"
    ? { ladder: PAYOUT_LADDER, end: "paid" }
    : { ladder: DEPOSIT_LADDER, end: "claimed" }
}

const BASE_CAPABILITIES: EarnCapabilities = {
  exitToL1: false,
  rawSusds: false,
  recurring: false,
  liveEstimate: true,
  growthFigure: true,
  movesFunds: false,
}

function delay(ms: number): Promise<void> {
  return ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms))
}

/** Deterministic bytes per record: the same id renders the same hashes after a reload. */
function prng(seed: string): () => number {
  let h = 0x811c9dc5
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return () => {
    h = Math.imul(h ^ (h >>> 15), h | 1)
    h ^= h + Math.imul(h ^ (h >>> 7), h | 61)
    return ((h ^ (h >>> 14)) >>> 0) / 4294967296
  }
}

function hexFrom(next: () => number, bytes: number): string {
  let out = ""
  for (let i = 0; i < bytes; i++) {
    const byte = Math.floor(next() * 256)
    out += byte.toString(16).padStart(2, "0")
  }
  return out
}

function hashOf(id: string, name: string): Hex {
  return `0x${hexFrom(prng(`${id}/${name}`), 32)}`
}

function addressOf(id: string, name: string): Address {
  return `0x${hexFrom(prng(`${id}/${name}`), 20)}`
}

function newId(now: number): string {
  return `earn_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

function priceAt(now: number): bigint {
  const years = (now - PRICE_EPOCH) / MS_PER_YEAR
  const price = PRICE_AT_EPOCH * Math.pow(1 + EARN_MOCK_APY, years)
  return BigInt(Math.round(price * 1e9)) * 10n ** 9n
}

function feesFor(kind: EarnMoveKind): EarnFees {
  const { releaseTip, portalCut, escrowTip } = EARN_MOCK_FEES
  return kind === "exit-l1"
    ? { releaseTip, portalCut: 0n, total: releaseTip }
    : { releaseTip, portalCut, escrowTip, total: releaseTip + portalCut + escrowTip }
}

function stageAt(elapsed: number, stages: Readonly<Record<EarnStage, number>>): EarnStage {
  if (elapsed < stages.building) return "building"
  if (elapsed < stages.building + stages.proving) return "proving"
  return "submitting"
}

function min(...values: bigint[]): bigint {
  return values.reduce((a, b) => (b < a ? b : a))
}

function feesOf(record: MockEarnRecord): EarnFees {
  const { releaseTip, portalCut, escrowTip, total } = record.fees
  return {
    releaseTip: BigInt(releaseTip),
    portalCut: BigInt(portalCut),
    ...(escrowTip === undefined ? {} : { escrowTip: BigInt(escrowTip) }),
    total: BigInt(total),
  }
}

function storedFees(fees: EarnFees): MockEarnRecord["fees"] {
  return {
    releaseTip: fees.releaseTip.toString(),
    portalCut: fees.portalCut.toString(),
    ...(fees.escrowTip === undefined ? {} : { escrowTip: fees.escrowTip.toString() }),
    total: fees.total.toString(),
  }
}

interface Clock {
  timeline: Readonly<Record<EarnMovePhase, number>>
  stages: Readonly<Record<EarnStage, number>>
  skyPaused: boolean
}

/** The phase a script parks this move in, if any: its own hold, or Sky's pause on every exit. */
function holdFor(record: MockEarnRecord, clock: Clock): EarnMovePhase | undefined {
  return record.holdAt ?? (clock.skyPaused && record.kind !== "stake" ? "finalizing_l1" : undefined)
}

/** Where the move stands at `now`: the phase and when it was entered, plus rungs completed. */
function locate(
  record: MockEarnRecord,
  now: number,
  clock: Clock,
): { phase: EarnMovePhase; enteredAt: number; completed: number } {
  const { ladder, end } = ladderFor(record.kind)
  const hold = holdFor(record, clock)
  // A scripted end freezes the timeline where it was when the script struck.
  const at = record.outcome ? Math.min(now, record.outcome.at) : now
  let t = record.startTime
  let completed = 0
  let phase = end
  let enteredAt = t
  for (const step of ladder) {
    const duration = hold === step ? Infinity : clock.timeline[step] + (record.extraMs?.[step] ?? 0)
    if (at < t + duration) {
      phase = step
      enteredAt = t
      break
    }
    t += duration
    enteredAt = t
    completed++
  }
  if (record.outcome) {
    return {
      phase: record.outcome.phase,
      enteredAt: record.outcome.at,
      completed: Math.min(completed, OUTCOME_RUNGS[record.outcome.phase]),
    }
  }
  return { phase, enteredAt, completed }
}

/**
 * When the derived move next changes on its own: the coming stage edge while submitting, else the
 * end of the current phase. Undefined once parked, scripted to an end or terminal. A timer on this
 * instant is what lets a phase shorter than the tick (fast `released`, 100 ms) be seen at all.
 */
function nextChangeAt(record: MockEarnRecord, now: number, clock: Clock): number | undefined {
  if (record.outcome) return undefined
  const { phase, enteredAt } = locate(record, now, clock)
  if (EARN_TERMINAL_PHASES.has(phase) || phase === holdFor(record, clock)) return undefined
  if (phase === "submitting") {
    const { building, proving } = clock.stages
    for (const edge of [building, building + proving]) {
      if (now < enteredAt + edge) return enteredAt + edge
    }
  }
  return enteredAt + clock.timeline[phase] + (record.extraMs?.[phase] ?? 0)
}

function materialize(record: MockEarnRecord, now: number, clock: Clock): EarnMove {
  const { phase, enteredAt, completed } = locate(record, now, clock)
  const terminal = EARN_TERMINAL_PHASES.has(phase)
  const stage = phase === "submitting" ? stageAt(now - enteredAt, clock.stages) : undefined
  const settled = phase === "claimed" || phase === "paid"
  const hashes: EarnMoveHashes = { ...record.hashes }
  if (completed >= 1 || stage === "submitting") hashes.l2Tx = hashOf(record.id, "l2Tx")
  if (completed >= 4) hashes.l1Release = hashOf(record.id, "l1Release")
  if (completed >= 6) hashes.escrowRun = hashOf(record.id, "escrowRun")
  if (phase === "claimed") hashes.claim = `claim_${record.id}`
  return {
    id: record.id,
    kind: record.kind,
    phase,
    ...(stage === undefined ? {} : { stage }),
    startTime: record.startTime,
    phaseEnteredAt: enteredAt,
    ...(terminal ? { endTime: enteredAt } : {}),
    inputAtomic: BigInt(record.inputAtomic),
    inputSymbol: record.inputSymbol,
    inputDecimals: record.inputDecimals,
    fees: feesOf(record),
    arrival: {
      daiNetAtomic: BigInt(record.arrival.daiNetAtomic),
      sharesAtomic: BigInt(record.arrival.sharesAtomic),
      sharePriceAtomic: BigInt(record.arrival.sharePriceAtomic),
      settled,
    },
    recipient: record.recipient,
    hashes,
    ...(record.recoveryTarget === undefined ? {} : { recoveryTarget: record.recoveryTarget }),
    ...(phase === "failed" ? { error: INTERRUPTED[record.kind] } : {}),
    ...(record.operationId === undefined ? {} : { operationId: record.operationId }),
    ...(record.reorgEpoch === undefined ? {} : { reorgEpoch: record.reorgEpoch }),
  }
}

/** What distinguishes one read of a move from the last; the list is re-emitted when it changes. */
function signatureOf(move: EarnMove): string {
  return [
    move.phase,
    move.stage ?? "",
    move.phaseEnteredAt,
    move.reorgEpoch ?? "",
    move.hashes.finalize ?? "",
    move.hashes.escrowRun ?? "",
    move.hashes.recovery ?? "",
  ].join(":")
}

/**
 * Shares and cost basis replayed from the moves that landed, oldest first: a claimed stake books
 * its net DAI at cost, an exit takes its shares and a pro rata slice of the cost with them.
 */
function bookPosition(moves: EarnMove[]): {
  sharesAtomic: bigint
  costBasisAtomic: bigint
  earningSince?: number
} {
  const landed = moves
    .filter((move) => move.phase === "claimed" || move.phase === "paid")
    .sort((a, b) => (a.endTime ?? 0) - (b.endTime ?? 0))
  let sharesAtomic = 0n
  let costBasisAtomic = 0n
  let earningSince: number | undefined
  for (const move of landed) {
    if (move.kind === "stake") {
      if (sharesAtomic === 0n && (move.arrival?.sharesAtomic ?? 0n) > 0n) {
        earningSince = move.endTime
      }
      sharesAtomic += move.arrival?.sharesAtomic ?? 0n
      costBasisAtomic += move.arrival?.daiNetAtomic ?? 0n
      continue
    }
    if (sharesAtomic <= 0n) continue
    const shares = min(move.inputAtomic, sharesAtomic)
    costBasisAtomic -= (costBasisAtomic * shares) / sharesAtomic
    sharesAtomic -= shares
    if (sharesAtomic === 0n) earningSince = undefined
  }
  return { sharesAtomic, costBasisAtomic, earningSince }
}

class MockEarnServiceImpl implements MockEarnService {
  private profile: EarnMockProfile
  private readonly store: RecordStorage<MockEarnRecord>
  private readonly now: () => number
  private moves: EarnMove[] = []
  private readonly signatures = new Map<string, string>()
  private snapshot: EarnSnapshot
  private snapshotKey = ""
  private hydrated = false
  private readAt: number
  private loadPromise: Promise<void> | null = null
  private soon: ReturnType<typeof setTimeout> | null = null
  private boundary: ReturnType<typeof setTimeout> | null = null
  private starts = 0
  private readonly listListeners = new Set<(records: EarnMove[]) => void>()
  private readonly snapshotListeners = new Set<() => void>()
  capabilities: EarnCapabilities

  constructor(storage: IStorageAdapter, private readonly options: MockEarnOptions) {
    this.profile = copyProfile(options.profile)
    this.now = options.now ?? (() => Date.now())
    this.readAt = this.now()
    this.store = new RecordStorage<MockEarnRecord>({
      storage,
      storageKey: EARN_MOCK_STORAGE_KEY,
      normalize: normalizeMockRecord,
      keyOf: (record) => record.id,
      sortBy: (record) => record.startTime,
      label: "MockEarnService",
    })
    this.capabilities = this.capabilitiesFor(this.profile)
    this.snapshot = this.buildSnapshot()
    this.snapshotKey = this.keyOf(this.snapshot)
  }

  // Profile

  getProfile(): EarnMockProfile {
    return copyProfile(this.profile)
  }

  setProfile(profile: EarnMockProfile): void {
    const was = this.profile
    this.profile = copyProfile(profile)
    this.capabilities = this.capabilitiesFor(this.profile)
    void this.applyProfileChange(was)
  }

  private capabilitiesFor(profile: EarnMockProfile): EarnCapabilities {
    const figma = profile.scripts.has("figma")
    return { ...BASE_CAPABILITIES, recurring: figma }
  }

  private clock(): Clock {
    return {
      timeline: EARN_MOCK_TIMELINES[this.profile.speed],
      stages: EARN_MOCK_STAGES[this.profile.speed],
      skyPaused: this.profile.scripts.has("sky-paused"),
    }
  }

  viewOptions(): EarnMoveViewOptions {
    const scale = this.profile.speed === "realistic" ? 1 : 1 / 100
    const timeline = this.clock().timeline
    const expectedMs: Partial<Record<EarnMovePhase, number>> = {}
    for (const phase of DEPOSIT_LADDER) expectedMs[phase] = timeline[phase]
    return {
      thresholds: {
        release: EARN_RELEASE_DELAYED_MS * scale,
        escrowRun: EARN_ESCROW_STUCK_MS * scale,
        credit: EARN_CREDIT_DELAYED_MS * scale,
      },
      expectedMs,
    }
  }

  /** Sky resuming lets parked exits run on from now; a reorg demotes the last claimed stake. */
  private async applyProfileChange(was: EarnMockProfile): Promise<void> {
    const now = this.now()
    if (was.scripts.has("sky-paused") && !this.profile.scripts.has("sky-paused")) {
      const paused = { ...this.clock(), skyPaused: true }
      for (const record of this.store.list()) {
        if (record.kind === "stake" || record.holdAt) continue
        const { phase, enteredAt } = locate(record, now, paused)
        if (phase === "finalizing_l1") await this.releaseHold(record.id, phase, enteredAt, now)
      }
    }
    if (this.profile.scripts.has("reorg") && !was.scripts.has("reorg")) await this.reorg(now)
    if (this.profile.scripts.has("seeded") && this.store.list().length === 0) await this.seed()
    this.rebuild(now)
    this.scheduleSoon()
  }

  // Records

  load(): Promise<void> {
    return (this.loadPromise ??= this.doLoad())
  }

  private async doLoad(): Promise<void> {
    await this.store.load()
    if (this.profile.scripts.has("seeded") && this.store.list().length === 0) await this.seed()
    if (this.profile.scripts.has("reorg")) await this.reorg(this.now())
    this.hydrated = true
    this.readAt = this.now()
    this.rebuild(this.now())
    this.scheduleSoon()
  }

  list(): EarnMove[] {
    return this.moves
  }

  get(moveId: string): EarnMove | undefined {
    return this.moves.find((move) => move.id === moveId)
  }

  onListChanged(listener: (records: EarnMove[]) => void): () => void {
    this.listListeners.add(listener)
    return () => {
      this.listListeners.delete(listener)
    }
  }

  async reset(): Promise<void> {
    await this.store.clearAll()
    this.signatures.clear()
    if (this.profile.scripts.has("seeded")) await this.seed()
    this.rebuild(this.now())
  }

  async seed(days = 1): Promise<void> {
    if (!Number.isInteger(days) || days < 0 || days > 36500)
      throw new Error("Invalid streak length")
    const now = this.now()
    const timeline = this.clock().timeline
    const duration = DEPOSIT_LADDER.reduce((total, phase) => total + timeline[phase], 0)
    const startTime = now - days * 24 * HOUR - duration
    const id = newId(startTime)
    const fees = feesFor("stake")
    const price = priceAt(startTime)
    const net = SEED_STAKE_ATOMIC - fees.total
    await this.store.setRecord(id, {
      id,
      kind: "stake",
      startTime,
      inputAtomic: SEED_STAKE_ATOMIC.toString(),
      inputSymbol: DAI_SYMBOL,
      inputDecimals: 18,
      fees: storedFees(fees),
      arrival: {
        daiNetAtomic: net.toString(),
        sharesAtomic: daiToShares(net, price).toString(),
        sharePriceAtomic: price.toString(),
      },
      recipient: addressOf(id, "escrow"),
      hashes: {},
    })
  }

  /** The newest claimed stake goes back to `pendingClaim` for 30 s; the position drops with it. */
  private async reorg(now: number): Promise<void> {
    const clock = this.clock()
    const stake = this.store
      .list()
      .filter((record) => record.kind === "stake" && record.reorgEpoch === undefined)
      .map((record) => ({ record, at: locate(record, now, clock) }))
      .find(({ at }) => at.phase === "claimed")
    if (!stake) return
    const { record, at } = stake
    await this.store.updateRecord(
      record.id,
      (current) =>
        current && {
          ...current,
          extraMs: {
            ...current.extraMs,
            pendingClaim: (current.extraMs?.pendingClaim ?? 0) + (now - at.enteredAt) + REORG_MS,
          },
          reorgEpoch: (current.reorgEpoch ?? 0) + 1,
        },
    )
  }

  /** The held phase ends now; the timeline runs on from here. */
  private async releaseHold(
    id: string,
    phase: EarnMovePhase,
    enteredAt: number,
    now: number,
  ): Promise<void> {
    const timeline = this.clock().timeline
    await this.store.updateRecord(
      id,
      (current) =>
        current && {
          ...current,
          holdAt: undefined,
          extraMs: {
            ...current.extraMs,
            [phase]: Math.max(0, now - enteredAt - timeline[phase]),
          },
        },
    )
  }

  // Derived reads

  /** Re-derive every move and the snapshot at `now`; listeners hear only what changed. */
  private rebuild(now: number): void {
    const clock = this.clock()
    let changed = false
    const seen = new Set<string>()
    const next = this.store.list().map((record) => {
      seen.add(record.id)
      const move = materialize(record, now, clock)
      const signature = signatureOf(move)
      const previous = this.moves.find((m) => m.id === record.id)
      if (previous && this.signatures.get(record.id) === signature) return previous
      this.signatures.set(record.id, signature)
      changed = true
      return move
    })
    for (const id of this.signatures.keys()) {
      if (!seen.has(id)) {
        this.signatures.delete(id)
        changed = true
      }
    }
    if (changed || next.length !== this.moves.length) {
      this.moves = next
      for (const listener of this.listListeners) listener(next)
    }
    this.publishSnapshot()
    this.armBoundary(now)
  }

  private buildSnapshot(): EarnSnapshot {
    const readAt = this.readAt
    const { sharesAtomic, costBasisAtomic, earningSince } = bookPosition(this.moves)
    const sharePriceAtomic = priceAt(readAt)
    const position: EarnPosition = {
      token: TOKEN,
      sharesAtomic,
      sharePriceAtomic,
      valueAtomic: sharesToDai(sharesAtomic, sharePriceAtomic),
      costBasisAtomic,
      earningSince,
      readAt,
      live: true,
    }
    return {
      position: this.hydrated ? position : null,
      rate: this.hydrated
        ? { ssrRay: ssrFromApy(EARN_MOCK_APY), apy: EARN_MOCK_APY, readAt }
        : null,
      health: this.health(readAt),
      hydrated: this.hydrated,
    }
  }

  private health(readAt: number): EarnHealth {
    return {
      sky: this.profile.scripts.has("sky-paused") ? "paused" : "ok",
      depositPortal: "ok",
      withdrawalPortal: this.profile.scripts.has("frozen") ? "frozen" : "ok",
      readAt,
    }
  }

  private keyOf(snapshot: EarnSnapshot): string {
    const { position, health } = snapshot
    return [
      snapshot.hydrated,
      position?.readAt ?? "",
      position?.sharesAtomic ?? "",
      position?.costBasisAtomic ?? "",
      position?.earningSince ?? "",
      health.sky,
      health.withdrawalPortal,
    ].join(":")
  }

  private publishSnapshot(): void {
    const next = this.buildSnapshot()
    const key = this.keyOf(next)
    if (key === this.snapshotKey) return
    this.snapshot = next
    this.snapshotKey = key
    for (const listener of this.snapshotListeners) listener()
  }

  getSnapshot(): EarnSnapshot {
    return this.snapshot
  }

  subscribe(listener: () => void): () => void {
    this.snapshotListeners.add(listener)
    return () => {
      this.snapshotListeners.delete(listener)
    }
  }

  async refresh(): Promise<void> {
    await this.load()
    this.readAt = this.now()
    this.rebuild(this.now())
  }

  // Timers

  start(): () => void {
    this.starts++
    void this.load().then(() => this.armBoundary(this.now()))
    const interval = setInterval(() => this.tick(), TICK_MS)
    return () => {
      clearInterval(interval)
      if (--this.starts > 0) return
      this.disarm()
      if (this.soon) clearTimeout(this.soon)
      this.soon = null
    }
  }

  private tick(): void {
    const now = this.now()
    if (now - this.readAt >= READ_EVERY_MS) this.readAt = now
    this.rebuild(now)
  }

  /**
   * One shot on the earliest coming stage or phase edge across every move, re-armed by the
   * rebuild it triggers; the interval alone would skip the fast profile's sub-second phases.
   * Only while started, so a stopped service holds no timers.
   */
  private armBoundary(now: number): void {
    this.disarm()
    if (this.starts === 0) return
    const clock = this.clock()
    let next: number | undefined
    for (const record of this.store.list()) {
      const at = nextChangeAt(record, now, clock)
      if (at !== undefined && (next === undefined || at < next)) next = at
    }
    if (next === undefined) return
    this.boundary = setTimeout(() => {
      this.boundary = null
      this.tick()
    }, Math.max(0, next - now))
  }

  private disarm(): void {
    if (this.boundary) clearTimeout(this.boundary)
    this.boundary = null
  }

  /** The `setTimeout(0)` chain: the instant profile lands a move on the next turn of the clock. */
  private scheduleSoon(): void {
    if (this.soon) return
    this.soon = setTimeout(() => {
      this.soon = null
      const before = this.moves
      this.tick()
      // Keep going while something still moved; a parked or settled list stops the chain.
      if (this.moves !== before && this.moves.some((m) => !EARN_TERMINAL_PHASES.has(m.phase))) {
        this.scheduleSoon()
      }
    }, 0)
  }

  // Quotes

  async quote(kind: EarnMoveKind, inputAtomic: bigint): Promise<EarnQuote> {
    await this.load()
    const now = this.now()
    const sharePriceAtomic = priceAt(now)
    const fees = feesFor(kind)
    const shares = this.snapshot.position?.sharesAtomic ?? 0n
    const capacityAtomic = this.profile.scripts.has("cap") ? CAPACITY_SHORT_ATOMIC : CAPACITY_ATOMIC
    const stake = kind === "stake"
    const daiAtomic = stake ? inputAtomic : sharesToDai(inputAtomic, sharePriceAtomic)
    const netAtomic = daiAtomic - fees.total
    const sharesEstimateAtomic = stake
      ? netAtomic > 0n
        ? daiToShares(netAtomic, sharePriceAtomic)
        : 0n
      : inputAtomic
    const home = stake ? this.options.homeBalanceAtomic() : null
    const short = stake && daiAtomic > capacityAtomic
    const limits: EarnLimitCheck = {
      publicLimit: daiAtomic > PUBLIC_LIMIT_ATOMIC ? "over" : "within",
      protocolCeiling: sharesEstimateAtomic > PROTOCOL_CEILING_SHARES ? "over" : "within",
      floor: daiAtomic < FLOOR_ATOMIC ? "below" : "within",
      ...(stake
        ? {
            capacity: {
              status: short ? "short" : "fits",
              availableAtomic: capacityAtomic,
              ...(short ? { refillMs: CAPACITY_REFILL_MS } : {}),
            },
          }
        : {}),
      sponsorship: "ok",
      maxAtomic: stake
        ? min(
            PUBLIC_LIMIT_ATOMIC,
            capacityAtomic,
            ...(home === null ? [] : [home > fees.total ? home - fees.total : 0n]),
          )
        : min(shares, daiToShares(PUBLIC_LIMIT_ATOMIC, sharePriceAtomic), PROTOCOL_CEILING_SHARES),
      floorAtomic: FLOOR_ATOMIC,
    }
    const covered = stake
      ? home === null || inputAtomic + fees.total <= home
      : inputAtomic <= shares
    const ok =
      inputAtomic > 0n &&
      limits.publicLimit === "within" &&
      limits.protocolCeiling === "within" &&
      limits.floor === "within" &&
      !short &&
      covered
    const steps = this.stepsFor(kind)
    return {
      kind,
      inputAtomic,
      fees,
      netAtomic,
      sharesEstimateAtomic,
      sharePriceAtomic,
      limits,
      expectedDurationMs: steps.reduce((sum, step) => sum + step.expectedMs, 0),
      steps,
      quotedAt: now,
      ok,
    }
  }

  /** The ladder's rungs with the timeline's time for each: a rung spans the phases up to its own. */
  private stepsFor(kind: EarnMoveKind): EarnDurationStep[] {
    const { timeline } = this.clock()
    const { ladder } = ladderFor(kind)
    const steps: EarnDurationStep[] = []
    let from = 0
    for (const step of earnSteps(kind)) {
      const to = ladder.indexOf(step.phase)
      const covered = to === -1 ? ladder.slice(from) : ladder.slice(from, to + 1)
      steps.push({
        label: step.label,
        expectedMs: covered.reduce((sum, phase) => sum + timeline[phase], 0),
      })
      from = to + 1
    }
    return steps
  }

  // Moves

  stake(inputDaiAtomic: bigint, opts?: EarnActionOptions): Promise<EarnMove> {
    return this.submit("stake", inputDaiAtomic, undefined, opts)
  }

  exitToL2(sharesAtomic: bigint, opts?: EarnActionOptions): Promise<EarnMove> {
    return this.submit("exit-l2", sharesAtomic, undefined, opts)
  }

  exitToL1(sharesAtomic: bigint, recipient: Address, opts?: EarnActionOptions): Promise<EarnMove> {
    return this.submit("exit-l1", sharesAtomic, recipient, opts)
  }

  /**
   * Record the move, then act out the pre-mine stages on the clock. Resolves as the burn goes on
   * its way; the row reads everything after that from the record. A stage callback that throws
   * (a closed prompt) leaves no record; the `fail` script leaves a failed one.
   */
  private async submit(
    kind: EarnMoveKind,
    inputAtomic: bigint,
    recipient: Address | undefined,
    opts?: EarnActionOptions,
  ): Promise<EarnMove> {
    await this.load()
    if (kind !== "stake" && this.snapshot.health.withdrawalPortal === "frozen") {
      throw new Error("Withdrawals from Earn are frozen right now.")
    }
    const quote = await this.quote(kind, inputAtomic)
    if (!quote.ok) throw new Error("This amount doesn't pass the rail's checks.")
    const now = this.now()
    const id = newId(now)
    const scripts = this.profile.scripts
    await this.store.setRecord(id, {
      id,
      kind,
      startTime: now,
      inputAtomic: inputAtomic.toString(),
      inputSymbol: kind === "stake" ? DAI_SYMBOL : TOKEN.symbol,
      inputDecimals: 18,
      fees: storedFees(quote.fees),
      arrival: {
        daiNetAtomic: quote.netAtomic.toString(),
        sharesAtomic: (quote.sharesEstimateAtomic ?? 0n).toString(),
        sharePriceAtomic: quote.sharePriceAtomic.toString(),
      },
      recipient: recipient ?? addressOf(id, "escrow"),
      ...(opts?.operationId === undefined ? {} : { operationId: opts.operationId }),
      ...(scripts.has("stalled")
        ? { holdAt: "finalizing_l1" }
        : scripts.has("stuck-escrow") && kind !== "exit-l1"
        ? { holdAt: "executingEscrow" }
        : {}),
      hashes: {},
    })
    this.rebuild(now)
    this.scheduleSoon()

    const stages = EARN_MOCK_STAGES[this.profile.speed]
    const stage = async (name: EarnStage) => {
      try {
        opts?.onStage?.(name)
      } catch (err) {
        await this.store.removeByKey(id)
        this.rebuild(this.now())
        throw err
      }
      await delay(stages[name])
    }
    await stage("building")
    await stage("proving")
    if (scripts.has("fail")) {
      await this.store.updateRecord(
        id,
        (current) => current && { ...current, outcome: { phase: "failed", at: this.now() } },
      )
      this.rebuild(this.now())
      throw new Error(INTERRUPTED[kind])
    }
    await stage("submitting")
    this.rebuild(this.now())
    this.scheduleSoon()
    const move = this.get(id)
    if (!move) throw new Error("Earn move vanished while submitting")
    return move
  }

  /** A parked relayer gives way on the second press; anything else is just a fresh read. */
  async checkAgain(moveId: string): Promise<void> {
    await this.load()
    const now = this.now()
    const record = this.store.getByKey(moveId)
    if (record?.holdAt === "finalizing_l1" && this.profile.scripts.has("stalled")) {
      const presses = (record.checkAgainPresses ?? 0) + 1
      if (presses >= 2) {
        const { enteredAt } = locate(record, now, this.clock())
        await this.releaseHold(moveId, "finalizing_l1", enteredAt, now)
      } else {
        await this.store.updateRecord(
          moveId,
          (current) => current && { ...current, checkAgainPresses: presses },
        )
      }
    }
    this.rebuild(now)
    this.scheduleSoon()
  }

  async runExit(moveId: string, exit: EarnMoveExit, opts?: EarnExitOptions): Promise<Hex | void> {
    await this.load()
    if (exit.kind === "check-again") return this.checkAgain(moveId)
    const record = this.store.getByKey(moveId)
    if (!record) throw new Error(`No Earn move ${moveId}`)
    const now = this.now()
    const { phase, enteredAt } = locate(record, now, this.clock())
    switch (exit.kind) {
      case "finalize": {
        if (phase !== "finalizing_l1") throw new Error("Nothing to finalize on this move.")
        await this.selfSubmit(opts)
        const hash = hashOf(moveId, "finalize")
        await this.store.updateRecord(
          moveId,
          (current) => current && { ...current, hashes: { ...current.hashes, finalize: hash } },
        )
        await this.releaseHold(moveId, phase, enteredAt, this.now())
        return this.settle(hash)
      }
      case "escrowRun": {
        if (phase !== "released" && phase !== "executingEscrow") {
          throw new Error("No escrow execution is pending on this move.")
        }
        await this.selfSubmit(opts)
        const hash = hashOf(moveId, "escrowRun")
        await this.store.updateRecord(
          moveId,
          (current) => current && { ...current, hashes: { ...current.hashes, escrowRun: hash } },
        )
        await this.releaseHold(moveId, phase, enteredAt, this.now())
        return this.settle(hash)
      }
      case "recover": {
        if (phase !== "released" && phase !== "executingEscrow" && phase !== "recoverable") {
          throw new Error("Nothing to recover on this move.")
        }
        await this.selfSubmit(opts)
        const hash = hashOf(moveId, "recovery")
        await this.store.updateRecord(
          moveId,
          (current) =>
            current && {
              ...current,
              holdAt: undefined,
              outcome: { phase: "recovered", at: this.now() },
              recoveryTarget: opts?.destination ?? current.recipient,
              hashes: { ...current.hashes, recovery: hash },
            },
        )
        return this.settle(hash)
      }
      case "raw-susds": {
        if (record.kind !== "exit-l1" || phase !== "finalizing_l1") {
          throw new Error("Raw sUSDS is only for an exit to Ethereum waiting on Sky.")
        }
        await this.selfSubmit(opts)
        const hash = hashOf(moveId, "finalize")
        await this.store.updateRecord(
          moveId,
          (current) =>
            current && {
              ...current,
              holdAt: undefined,
              outcome: { phase: "paid", at: this.now() },
              hashes: { ...current.hashes, finalize: hash },
            },
        )
        return this.settle(hash)
      }
    }
  }

  /** The user's own L1 transaction: three stages a second apart, none on the instant profile. */
  private async selfSubmit(opts?: EarnExitOptions): Promise<void> {
    const ms = this.profile.speed === "instant" ? 0 : EXIT_STAGE_MS
    const stages: EarnExitStage[] = ["signing", "awaiting-browser", "confirming"]
    for (const stage of stages) {
      opts?.onStage?.(stage)
      await delay(ms)
    }
  }

  private settle(hash: Hex): Hex {
    this.rebuild(this.now())
    this.scheduleSoon()
    return hash
  }
}

function copyProfile(profile: EarnMockProfile): EarnMockProfile {
  return { speed: profile.speed, scripts: new Set(profile.scripts) }
}

/**
 * A factory, not a `get(storage, opts)` singleton: later options must never be dropped. The
 * gateway memoizes one per page load.
 */
export function createMockEarnService(
  storage: IStorageAdapter,
  options: MockEarnOptions,
): MockEarnService {
  return new MockEarnServiceImpl(storage, options)
}
