/**
 * The Earn port. Front-core owns the vocabulary; adapters fill it. No contract calls live here.
 *
 * Units: every amount that crosses this port is a base-unit bigint (18-decimal DAI or shares).
 * Adapters convert at their edge: the mock's persisted record and a `WithdrawalRecord.rawAmount`
 * are strings, and both become bigint inside `list()`. The UI formats bigints in one place
 * (`earnFormat.ts`).
 */

import type { Address, Hex } from "viem"
import type { CachedRecordSource } from "../../../hooks/useCachedRecords"

export type EarnMoveKind = "stake" | "exit-l2" | "exit-l1"

/**
 * Burn → release into a per-move Sky escrow → escrow execution → destination claim.
 * `released` means the escrow is funded; `executingEscrow` waits for its portal deposit.
 * Direct L1 withdrawals end at `paid` without an escrow or a destination claim.
 */
export type EarnMovePhase =
  | "submitting"
  | "l2_mined"
  | "awaiting_proven"
  | "finalizing_l1"
  | "released"
  | "executingEscrow"
  | "pendingClaim"
  | "claimed"
  | "paid"
  | "recoverable"
  | "recovered"
  | "failed"

/** Phases that stop watching and stamp `endTime`. */
export const EARN_TERMINAL_PHASES: ReadonlySet<EarnMovePhase> = new Set<EarnMovePhase>([
  "claimed",
  "paid",
  "recovered",
  "failed",
])

/** Phases each kind can occupy; the copy table and the mock are checked against this. */
export const EARN_PHASES_BY_KIND: Readonly<Record<EarnMoveKind, readonly EarnMovePhase[]>> = {
  "stake": [
    "submitting",
    "l2_mined",
    "awaiting_proven",
    "finalizing_l1",
    "released",
    "executingEscrow",
    "pendingClaim",
    "claimed",
    "recoverable",
    "recovered",
    "failed",
  ],
  "exit-l2": [
    "submitting",
    "l2_mined",
    "awaiting_proven",
    "finalizing_l1",
    "released",
    "executingEscrow",
    "pendingClaim",
    "claimed",
    "recoverable",
    "recovered",
    "failed",
  ],
  "exit-l1": ["submitting", "l2_mined", "awaiting_proven", "finalizing_l1", "paid", "failed"],
}

/** Same words as `WithdrawStage`; the sheet's stage line reads them unchanged. */
export type EarnStage = "building" | "proving" | "submitting"

/** Same words as `L1ExitStage`; self-submits through the L1 exit channel report them. */
export type EarnExitStage = "signing" | "awaiting-browser" | "confirming"

/** Every deduction on a move, DAI base units. Absent until each part is known, never guessed. */
export interface EarnFees {
  /** Source release tip after its withdrawal subsidy, paid in DAI. */
  releaseTip: bigint
  /** DAI portal cut: withdrawal on stake, deposit on exit-l2; zero on exit-l1. */
  portalCut: bigint
  /** Escrow execution tip in DAI; absent on a direct L1 withdrawal. */
  escrowTip?: bigint
  total: bigint
}

/** What lands. From the quote at submit; overwritten from destination Deposit events at claim. */
export interface EarnArrival {
  daiNetAtomic?: bigint
  sharesAtomic?: bigint
  /** DAI per 1e18 shares when the figures were fixed. */
  sharePriceAtomic?: bigint
  /** True once the figures come from chain events rather than the quote. */
  settled: boolean
}

export interface EarnMoveHashes {
  l2Tx?: Hex
  l1Release?: Hex
  escrowRun?: Hex
  claim?: string
  finalize?: Hex
  recovery?: Hex
}

/** A stored move. No derived state here: `earnMoveView()` adds delayed/exits/location at read. */
export interface EarnMove {
  /** `earn_<base36 ts>_<rand>` on the mock; the withdrawal `localId` on the real adapter. */
  id: string
  kind: EarnMoveKind
  phase: EarnMovePhase
  /** Pre-mine sub-state, only while `phase === "submitting"`. */
  stage?: EarnStage
  startTime: number
  phaseEnteredAt: number
  endTime?: number
  /** Stake: DAI burned. Exit: shares burned. */
  inputAtomic: bigint
  inputSymbol: string
  inputDecimals: number
  fees?: EarnFees
  arrival?: EarnArrival
  /** Sky escrow (stake, exit-l2) or the user's L1 address (exit-l1). */
  recipient?: Address
  hashes: EarnMoveHashes
  recoveryTarget?: Address
  error?: string
  operationId?: string
  /** Incremented when chain reconciliation demotes a move after a reorg. */
  reorgEpoch?: number
}

export interface EarnToken {
  l2Address: string
  symbol: string
  decimals: number
}

export interface EarnRate {
  /** Sky's per-second savings rate, RAY (1e27). The mock derives it from a fixed APY. */
  ssrRay: bigint
  /** Yearly, as a fraction: 0.055 is 5.5%. */
  apy: number
  readAt: number
}

export interface EarnPosition {
  token: EarnToken
  sharesAtomic: bigint
  /** DAI per 1e18 shares at `readAt`. */
  sharePriceAtomic: bigint
  /** `sharesAtomic * sharePriceAtomic / 1e18`, DAI base units. */
  valueAtomic: bigint
  /**
   * App-booked from claimed stakes less exits; absent when any stake behind the shares lacks
   * figures.
   */
  costBasisAtomic?: bigint
  /** Verified start of the current uninterrupted funded period, in Unix milliseconds. */
  earningSince?: number
  readAt: number
  /** False while the figure comes from the cache, the mirror of `useBalance().balanceKnown`. */
  live: boolean
}

export type EarnHealthState = "ok" | "paused" | "frozen" | "unknown"

export interface EarnHealth {
  sky: EarnHealthState
  depositPortal: EarnHealthState
  withdrawalPortal: EarnHealthState
  readAt: number
}

/**
 * What this adapter can do. The UI shows, disables or hides from these, never from adapter
 * identity.
 */
export interface EarnCapabilities {
  exitToL1: boolean
  rawSusds: boolean
  /** A standing monthly stake. No adapter can schedule a passkey-signed tx; false on both today. */
  recurring: boolean
  /**
   * Whether projecting value between reads from `rate.apy` is meaningful to show, as an
   * estimate.
   */
  liveEstimate: boolean
  /** Whether `costBasisAtomic`, and so a growth figure, can ever be available. */
  growthFigure: boolean
  /**
   * Whether moves debit and credit real balances. The mock says false.
   */
  movesFunds: boolean
}

export interface EarnLimitCheck {
  publicLimit: "within" | "over" | "valuation-unavailable"
  protocolCeiling: "within" | "over" | "credit-unknown"
  floor: "within" | "below"
  capacity?: {
    status: "fits" | "short" | "unavailable"
    availableAtomic?: bigint
    refillMs?: number
  }
  /** Sponsorship availability for the burn and destination claim; checked by the adapter. */
  sponsorship: "ok" | "exhausted" | "unknown"
  /** The largest input that passes every check, when known. */
  maxAtomic?: bigint
  /** Minimum input after fees and portal limits, DAI base units. */
  floorAtomic: bigint
}

export interface EarnDurationStep {
  label: string
  expectedMs: number
}

export interface EarnQuote {
  kind: EarnMoveKind
  inputAtomic: bigint
  fees: EarnFees
  /** DAI that lands; an exit's figure is at `sharePriceAtomic`. */
  netAtomic: bigint
  sharesEstimateAtomic?: bigint
  sharePriceAtomic: bigint
  limits: EarnLimitCheck
  /** Sum of `steps`; the adapter owns the number, the UI only words it (`durationCopy`). */
  expectedDurationMs: number
  steps: EarnDurationStep[]
  quotedAt: number
  /** Every check passed; the CTA enables on this alone. */
  ok: boolean
}

export type EarnMoveExit =
  | { kind: "check-again" }
  | { kind: "finalize" }
  | { kind: "escrowRun" }
  | { kind: "recover" }
  | { kind: "raw-susds" }

export interface EarnSnapshot {
  position: EarnPosition | null
  rate: EarnRate | null
  health: EarnHealth
  /** Position and rate have been read at least once, from cache or live. */
  hydrated: boolean
}

export interface EarnActionOptions {
  onStage?: (stage: EarnStage) => void
  operationId?: string
}

export interface EarnExitOptions {
  destination?: Address
  onStage?: (stage: EarnExitStage) => void
  onHelperOpened?: (url: string) => void
}

/**
 * The port. Moves are a `CachedRecordSource`, so `useCachedRecords` consumes them unchanged; the
 * snapshot is `useSyncExternalStore`-shaped. `stake`/`exit*` resolve once the move is recorded and
 * the burn is on its way; the real adapter may resolve later (`runBurn` returns at `l2_mined`).
 * The UI keys nothing on the resolution point: sheets close through `OperationHandOff` and read
 * progress from the record.
 */
export interface EarnService extends CachedRecordSource<EarnMove> {
  readonly capabilities: EarnCapabilities
  getSnapshot(): EarnSnapshot
  subscribe(listener: () => void): () => void
  /** Re-read position, rate and health now; trackers keep their own cadence. */
  refresh(): Promise<void>
  /** Begin polling and timers. The returned function stops them. */
  start(): () => void
  get(moveId: string): EarnMove | undefined
  quote(kind: EarnMoveKind, inputAtomic: bigint, recipient?: Address): Promise<EarnQuote>
  stake(inputDaiAtomic: bigint, opts?: EarnActionOptions): Promise<EarnMove>
  exitToL2(sharesAtomic: bigint, opts?: EarnActionOptions): Promise<EarnMove>
  exitToL1(sharesAtomic: bigint, recipient: Address, opts?: EarnActionOptions): Promise<EarnMove>
  /**
   * Post-mine "Check again": an immediate re-poll of one move (`tracker.retry` on the real
   * rail).
   */
  checkAgain(moveId: string): Promise<void>
  runExit(moveId: string, exit: EarnMoveExit, opts?: EarnExitOptions): Promise<Hex | void>
}
