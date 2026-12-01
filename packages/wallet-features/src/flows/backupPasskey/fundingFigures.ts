import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { formatUnits } from "viem"
import { fmt } from "../../fmt"
import { tokenFigure, usdBalance } from "../../format"
import copy from "../../operations/operation.copy"

export const formatDai = (atomic: bigint) =>
  tokenFigure(formatUnits(atomic, DEFAULT_DECIMALS), "DAI")

/** A backup passkey's funding as an operation's one line, after its verb ("Withdrawing"). */
export const fundingSummary = (atomic: bigint) =>
  `${usdBalance(formatUnits(atomic, DEFAULT_DECIMALS))} to your backup passkey`

/**
 * A move send as an operation's one line, after its verb ("Moving"): a backup add's to the new
 * account, or a chunk from the previous one.
 */
export const moveSummary = (atomic: bigint, line: keyof typeof copy.moves = "toNewAccount") =>
  fmt(copy.moves[line], { amount: usdBalance(formatUnits(atomic, DEFAULT_DECIMALS)) })
