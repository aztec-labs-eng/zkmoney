import { parseUnits } from "viem"
import { DEFAULT_DECIMALS, PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"

/**
 * The `TX_AMOUNT_CAP()` of a test's 18-decimal portal. It is a test input, not a deployment's
 * value: over the published limit, so a case can reach either limit first.
 */
export const TX_AMOUNT_CAP = (parseUnits(String(PUBLIC_TX_LIMIT_USD), DEFAULT_DECIMALS) * 11n) / 10n
