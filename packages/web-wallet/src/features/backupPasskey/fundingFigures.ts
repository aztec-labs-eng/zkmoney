import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { formatUnits } from "viem"
import { tokenFigure, usdBalance } from "../../ui/format"

export const formatDai = (atomic: bigint) =>
  tokenFigure(formatUnits(atomic, DEFAULT_DECIMALS), "DAI")

/** A backup passkey's funding as an operation's one line, after its verb ("Withdrawing"). */
export const fundingSummary = (atomic: bigint) =>
  `${usdBalance(formatUnits(atomic, DEFAULT_DECIMALS))} to your backup passkey`
