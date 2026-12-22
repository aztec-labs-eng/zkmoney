import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { formatUnits } from "viem"
import { fmt } from "../../fmt"
import { tokenFigure, usdAtomicFloor, usdBalance } from "../../format"
import copy from "../../operations/operation.copy"
import moveCopy from "../../backupPasskey/screens/MoveFundsScreen/MoveFundsScreen.copy"

export const formatDai = (atomic: bigint) =>
  tokenFigure(formatUnits(atomic, DEFAULT_DECIMALS), "DAI")

export const fundingSummary = (atomic: bigint) =>
  `${usdBalance(formatUnits(atomic, DEFAULT_DECIMALS))} to your backup passkey`

export const moveSummary = (
  value: bigint | undefined,
  line: keyof typeof copy.moves = "toNewAccount",
) =>
  fmt(copy.moves[line], {
    amount: value === undefined ? moveCopy.savings : usdAtomicFloor(value),
  })
