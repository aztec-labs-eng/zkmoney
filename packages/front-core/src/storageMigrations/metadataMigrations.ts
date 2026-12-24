/**
 * Storage migration: an upgrade run's record as older builds saved it. Its `error` held the
 * failure's message, and its `waitReason` the sdk's subsidy sentences joined by spaces. A run also
 * sent a sponsorship transaction, and halted for good when its deployments changed after it had
 * spent the account's one sponsored allowance. Remove when no supported build older than the one
 * that asks a relayer for the account update remains.
 */
import type { ErrorCode, Failure } from "../engine/errors"
import type {
  MetadataMigrationPhase,
  MetadataMigrationRecord,
} from "../core/migration/metadataMigrationFlow"

/** The sdk's sentences an older build saved as `waitReason`, by their codes. */
const SAVED_WAIT_REASONS: [string, ErrorCode][] = [
  ["The old version is not closed yet.", "migration.sourceOpen"],
  ["This amount is too small to move.", "migration.amountBelowMinimum"],
  ["Price data is out of date. Try again later.", "migration.priceStale"],
  ["The fund that pays for moves is low. Try again later.", "migration.subsidyLow"],
  ["Moves are paused. Try again later.", "migration.subsidyPaused"],
  ["Moves are not available now. Try again later.", "migration.subsidyUnavailable"],
]

type SavedPhase = MetadataMigrationPhase | "subscribing"

/** A saved run, as this build or an older one wrote it. */
export type SavedMetadataMigrationRecord = Omit<
  MetadataMigrationRecord,
  "phase" | "error" | "halt" | "haltedIn" | "waitReason"
> & {
  phase: SavedPhase
  error?: Failure | string
  halt?: MetadataMigrationRecord["halt"] | "account"
  haltedIn?: SavedPhase
  waitReason?: ErrorCode[] | string
  /** The sponsorship transaction, and what the run read of it and of the account's allowance. */
  subscriptionTx?: string
  subscriptionStatus?: string
  allowance?: string
}

const waitCodes = (words: string): ErrorCode[] =>
  SAVED_WAIT_REASONS.map(([said, code]) => [words.indexOf(said), code] as const)
    .filter(([at]) => at >= 0)
    .sort(([a], [b]) => a - b)
    .map(([, code]) => code)

/** `subscribing` had nothing left for the user, as `waiting` has. */
const phaseOf = (phase: SavedPhase): MetadataMigrationPhase =>
  phase === "subscribing" ? "waiting" : phase

/**
 * The run as this build saves it. A worded `error` becomes `migration.stepUnfinished` with the
 * words as its detail, and a worded `waitReason` the codes of its sentences, in the order it saved
 * them. An `account` halt becomes a stale plan, since the migration rail pays for another update,
 * and the sponsorship transaction joins the setups that need no more following. A record this build
 * saved stays as it is.
 */
export function migrateMetadataMigrationRecord(
  saved: SavedMetadataMigrationRecord,
): MetadataMigrationRecord {
  const { phase, error, halt, haltedIn, waitReason, ...sent } = saved
  const { subscriptionTx, subscriptionStatus: _, allowance: __, ...run } = sent
  return {
    ...run,
    phase: phaseOf(phase),
    ...(error !== undefined && {
      error:
        typeof error === "string" ? { code: "migration.stepUnfinished", detail: error } : error,
    }),
    ...(waitReason !== undefined && {
      waitReason: typeof waitReason === "string" ? waitCodes(waitReason) : waitReason,
    }),
    ...(halt === "account"
      ? { stale: true }
      : { ...(halt && { halt }), ...(haltedIn && { haltedIn: phaseOf(haltedIn) }) }),
    ...(subscriptionTx && {
      previousSetupTxs: [...(run.previousSetupTxs ?? []), subscriptionTx],
    }),
  }
}
