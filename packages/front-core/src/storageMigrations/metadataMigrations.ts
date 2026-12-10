/**
 * Storage migration: an upgrade run's record as older builds saved it, with words where codes now
 * stand. Its `error` held the failure's message, and its `waitReason` the sdk's subsidy sentences
 * joined by spaces. Remove when no supported build older than the one that saves codes for a stop or
 * a wait remains.
 */
import type { ErrorCode, Failure } from "../engine/errors"
import type { MetadataMigrationRecord } from "../core/migration/metadataMigrationFlow"

/** The sdk's sentences an older build saved as `waitReason`, by their codes. */
const SAVED_WAIT_REASONS: [string, ErrorCode][] = [
  ["The old version is not closed yet.", "migration.sourceOpen"],
  ["This amount is too small to move.", "migration.amountBelowMinimum"],
  ["Price data is out of date. Try again later.", "migration.priceStale"],
  ["The fund that pays for moves is low. Try again later.", "migration.subsidyLow"],
  ["Moves are paused. Try again later.", "migration.subsidyPaused"],
  ["Moves are not available now. Try again later.", "migration.subsidyUnavailable"],
]

/** A saved run, as this build or an older one wrote it. */
export type SavedMetadataMigrationRecord = Omit<MetadataMigrationRecord, "error" | "waitReason"> & {
  error?: Failure | string
  waitReason?: ErrorCode[] | string
}

/**
 * The run with an older build's words turned into codes. A worded `error` becomes
 * `migration.stepUnfinished` with the words as its detail, and a worded `waitReason` the codes of
 * its sentences, in the order it saved them. A record that holds codes stays as it is.
 */
export function migrateMetadataMigrationRecord(
  record: SavedMetadataMigrationRecord,
): MetadataMigrationRecord {
  if (typeof record.error === "string")
    record.error = { code: "migration.stepUnfinished", detail: record.error }
  const words = record.waitReason
  if (typeof words === "string")
    record.waitReason = SAVED_WAIT_REASONS.map(
      ([said, code]) => [words.indexOf(said), code] as const,
    )
      .filter(([at]) => at >= 0)
      .sort(([a], [b]) => a - b)
      .map(([, code]) => code)
  return record as MetadataMigrationRecord
}
