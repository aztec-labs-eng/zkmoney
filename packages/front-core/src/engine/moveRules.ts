import { parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { withdrawalLimitProblem } from "../core/services/limits/amountLimits"
import {
  sharesBurnLimitProblem,
  sharesBurnMax,
  withdrawalMaxAtomic,
} from "../core/services/limits/withdrawalLimit"
import { amountProblem } from "../utils/amountInput"
import { floorToCents, parseAmount } from "../utils/amountText"
import type { MoveRules } from "./moveQuoteView"

/** The amount field's parse and Main's and Savings' limits, as the web wallet applies them. */
export const moveRules: MoveRules = {
  amountAtomic: (text) =>
    !amountProblem(text) && parseAmount(text) > 0 ? parseUnits(text, DEFAULT_DECIMALS) : undefined,
  floorToCents,
  withdrawalLimitProblem,
  withdrawalMaxAtomic,
  sharesBurnLimitProblem,
  sharesBurnMax,
}
