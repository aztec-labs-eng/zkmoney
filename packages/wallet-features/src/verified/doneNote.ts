import { fmt } from "../fmt"
import { formatPublicLimit } from "../limits/publicLimitWords"
import { liftedCeiling } from "../limits/withdrawalLimit"
import { plainDecimal } from "../money"
import copy from "./verified.copy"

/** The limit the user opens the verify sheet to raise: the tier's one limit bounds both. */
export type RaisedLimit = "deposit" | "withdrawal"

const NOTES = {
  deposit: { plain: copy.verify.doneNote, figures: copy.verify.doneNoteLimit },
  withdrawal: {
    plain: copy.verify.withdrawalDoneNote,
    figures: copy.verify.withdrawalDoneNoteLimit,
  },
} as const

/**
 * What the verify sheet says of the limit it `raises` to the tier's `tierLimit`, base units of a
 * coin counted as $1. It has no figures while `decimals` is unread. Undefined for a withdrawal
 * whose limit the tier does not raise.
 */
export function selectDoneNote(
  raises: RaisedLimit,
  tierLimit: bigint,
  decimals: number | undefined,
): string | undefined {
  if (raises === "withdrawal" && liftedCeiling(tierLimit, decimals) === undefined) return undefined
  const { plain, figures } = NOTES[raises]
  return decimals === undefined
    ? plain
    : fmt(figures, {
        from: formatPublicLimit(),
        to: formatPublicLimit(plainDecimal({ atomic: tierLimit, decimals })),
      })
}
