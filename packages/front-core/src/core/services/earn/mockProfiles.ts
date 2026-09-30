/**
 * What the mock rail runs on: a speed (how long each phase takes) and a set of scripts (which
 * failure or design-review branch to act out). The page picks both from `?earnMock=fast,stalled`
 * and the on-page panel; `MockEarnService` derives every move's phase from its start time against
 * the speed's timeline, so a closed tab pauses nothing and fake timers drive the tests.
 */
import type { EarnMovePhase, EarnStage } from "./types"

export type EarnMockSpeed = "realistic" | "fast" | "instant"

/**
 * Composable branches. `stalled`: the relayer never releases (`finalizing_l1`) until Check again
 * is pressed twice or the user finalizes. `stuck-sweep`: the sweep never lands until swept by
 * hand or recovered. `sky-paused`: exits wait at `finalizing_l1`, never `released`. `cap`: the
 * rail has 400 DAI of capacity. `fail`: the burn is interrupted after proving. `frozen`: the
 * withdrawal portal is frozen. `reorg`: the last claimed stake is demoted for 30 s. `seeded`: one
 * claimed $1,000 stake from yesterday on first load. `figma`: Include cents and Every month are
 * live for design review; nothing moves.
 */
export type EarnMockScript =
  | "stalled"
  | "stuck-sweep"
  | "sky-paused"
  | "cap"
  | "fail"
  | "frozen"
  | "reorg"
  | "seeded"
  | "figma"

export interface EarnMockProfile {
  speed: EarnMockSpeed
  scripts: ReadonlySet<EarnMockScript>
}

const SECOND = 1000
const MINUTE = 60 * SECOND

/** Pre-mine stages of `submitting`, ms; the phase lasts their sum. Instant runs them in one turn. */
export const EARN_MOCK_STAGES: Readonly<
  Record<EarnMockSpeed, Readonly<Record<EarnStage, number>>>
> = {
  realistic: { building: SECOND, proving: 3 * SECOND, submitting: 2 * SECOND },
  // A hundredth of realistic, with proving held at a second so the stage line can be read.
  fast: { building: 10, proving: SECOND, submitting: 20 },
  instant: { building: 0, proving: 0, submitting: 0 },
}

function stagesTotal(speed: EarnMockSpeed): number {
  const stages = EARN_MOCK_STAGES[speed]
  return stages.building + stages.proving + stages.submitting
}

/** About 57 minutes end to end: the "usually about …" figures the copy table promises. */
const REALISTIC: Readonly<Record<EarnMovePhase, number>> = {
  submitting: stagesTotal("realistic"),
  l2_mined: 20 * SECOND,
  awaiting_proven: 40 * MINUTE,
  finalizing_l1: 15 * MINUTE,
  released: 10 * SECOND,
  sweeping: 50 * SECOND,
  pendingClaim: 45 * SECOND,
  claimed: 0,
  paid: 0,
  recoverable: 0,
  recovered: 0,
  failed: 0,
}

function scaled(factor: number, submitting: number): Readonly<Record<EarnMovePhase, number>> {
  const out = {} as Record<EarnMovePhase, number>
  for (const phase of Object.keys(REALISTIC) as EarnMovePhase[]) {
    out[phase] = Math.round(REALISTIC[phase] * factor)
  }
  out.submitting = submitting
  return out
}

/**
 * Per-phase durations, ms, by speed. Terminal phases take no time. `fast` is a hundredth of
 * realistic (about 35 s, proving still visible); `instant` is all zero, advanced on a
 * `setTimeout(0)` chain so a test's `advanceTimersByTime(1)` lands the move.
 */
export const EARN_MOCK_TIMELINES: Readonly<
  Record<EarnMockSpeed, Readonly<Record<EarnMovePhase, number>>>
> = {
  realistic: REALISTIC,
  fast: scaled(1 / 100, stagesTotal("fast")),
  instant: scaled(0, 0),
}

const DAI = 10n ** 18n

/**
 * Placeholders, not deployed values: the `dev/demoFixtures.ts` figures (0.10 tip, 0.10 cut, and
 * 0.35 arriving as the 0.25 SIPA fee plus the 0.10 portal cut). The panel says so on screen.
 */
export const EARN_MOCK_FEES: Readonly<{ exitTip: bigint; exitCut: bigint; arrivalFee: bigint }> = {
  exitTip: DAI / 10n,
  exitCut: DAI / 10n,
  arrivalFee: (35n * DAI) / 100n,
}

/** Sky's rate on the mock, fixed: 5.5%. */
export const EARN_MOCK_APY = 0.055
