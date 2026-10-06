export { EARN_PHASES_BY_KIND, EARN_TERMINAL_PHASES } from "./types"
export type {
  EarnActionOptions,
  EarnArrival,
  EarnCapabilities,
  EarnDurationStep,
  EarnExitOptions,
  EarnExitStage,
  EarnFees,
  EarnHealth,
  EarnHealthState,
  EarnLimitCheck,
  EarnMove,
  EarnMoveExit,
  EarnMoveHashes,
  EarnMoveKind,
  EarnMovePhase,
  EarnPosition,
  EarnQuote,
  EarnRate,
  EarnService,
  EarnSnapshot,
  EarnStage,
  EarnToken,
} from "./types"

export {
  EARN_CREDIT_DELAYED_MS,
  EARN_RELEASE_DELAYED_MS,
  EARN_SUBMIT_TIMEOUT_MS,
  EARN_ESCROW_STUCK_MS,
  earnMoveView,
  fundsLocationFor,
  isEarnMoveDelayed,
} from "./earnMoveView"
export type { EarnFundsLocation, EarnMoveView, EarnMoveViewOptions } from "./earnMoveView"

export { earnSummary } from "./earnSummary"
export type { EarnSummary } from "./earnSummary"

export {
  EARN_DELAYED_SUBLINE,
  EARN_RECOVER_NOTE,
  apyLabel,
  durationCopy,
  earnPhaseCopy,
} from "./earnCopy"
export type { EarnPhaseCopy } from "./earnCopy"

export { earnStepIndex, earnSteps } from "./earnSteps"
export type { EarnStep } from "./earnSteps"

export {
  apyFromSsr,
  daiToShares,
  daysToEarn,
  grow,
  projectLumpSum,
  projectSeries,
  projectValueAtomic,
  sharesToDai,
  simpleEarnings,
  ssrFromApy,
} from "./earnMath"
export type { ProjectionPoint } from "./earnMath"

export { EarnPreferencesStore } from "./EarnPreferencesStore"
export type { EarnPreferences } from "./EarnPreferencesStore"

export { EARN_MOCK_APY, EARN_MOCK_FEES, EARN_MOCK_TIMELINES } from "./mockProfiles"
export type { EarnMockProfile, EarnMockScript, EarnMockSpeed } from "./mockProfiles"

export { createMockEarnService } from "./MockEarnService"
export type { MockEarnOptions, MockEarnService } from "./MockEarnService"

export { SavingsMoveStore } from "./SavingsMoveStore"
export type { SavedSavingsMove, SavingsDeploymentContext } from "./SavingsMoveStore"
