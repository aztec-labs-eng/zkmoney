import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { formatUnits } from "viem"
import { fmt } from "../../fmt"
import { tokenFigure, usdAtomicFloor, usdBalance } from "../../format"
import copy from "../../operations/operation.copy"
import moveCopy from "../../backupPasskey/screens/MoveFundsScreen/MoveFundsScreen.copy"

export const formatDai = (atomic: bigint) =>
  tokenFigure(formatUnits(atomic, DEFAULT_DECIMALS), "DAI")

/** A backup passkey's funding as an operation's one line, after its verb ("Withdrawing"). */
export const fundingSummary = (atomic: bigint) =>
  `${usdBalance(formatUnits(atomic, DEFAULT_DECIMALS))} to your backup passkey`

/**
 * A move send as an operation's one line, after its verb ("Moving"): a backup add's to the new
 * account, or a chunk from the previous one. `value` is the send in dollars at `DEFAULT_DECIMALS`,
 * as Savings' own line prices it; without one the line names Savings in its place, as Savings'
 * line does when its price does not read.
 */
export const moveSummary = (
  value: bigint | undefined,
  line: keyof typeof copy.moves = "toNewAccount",
) =>
  fmt(copy.moves[line], {
    amount: value === undefined ? moveCopy.savings : usdAtomicFloor(value),
  })
