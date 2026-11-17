import { parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { MoveFlowDeps, MoveFlowState, MoveRules } from "@obsidion/front-core"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import { showReportableError } from "../../../errors/errorModal"
import { failureCode, fireEvent } from "../../../lib/analytics"
import type { Session } from "../../../session/session"
import { amountError, floorToCents, parseAmount } from "../../../ui/format"
import {
  sharesBurnLimitProblem,
  sharesBurnMax,
  withdrawalLimitProblem,
  withdrawalMaxAtomic,
} from "../../limits/withdrawalLimit"
import { failureCodeOf } from "../../operations/operations"
import { moveOperationId } from "../movesSession"

/** The amount field's parse and Main's and Savings' limits, as the web wallet applies them. */
export const moveRules: MoveRules = {
  amountAtomic: (text) =>
    !amountError(text) && parseAmount(text) > 0 ? parseUnits(text, DEFAULT_DECIMALS) : undefined,
  floorToCents,
  withdrawalLimitProblem,
  withdrawalMaxAtomic,
  sharesBurnLimitProblem,
  sharesBurnMax,
}

/** The burn sequence seeds the burn's record just before the burn: past it a cancel is too late. */
export const seededFor =
  (operationId: string | undefined) =>
  ({ records }: { records: readonly { operationId?: string }[] }) =>
    records.some((r) => r.operationId === operationId)

/** The move flow's services from the session it runs in. */
export function moveFlowDeps(session: Session, initial: MoveFlowState): MoveFlowDeps {
  return {
    initial,
    moveQuote: session.moveQuote ?? undefined,
    vaultSwapQuote: session.vaultSwapQuote ?? undefined,
    moves: async () => session.moveCommands?.ready(),
    operationId: moveOperationId,
    seeded: (operationId) => seededFor(operationId)(session.withdrawals.list.get()),
    isPasskeyCancelled,
    failureCodeOf,
    failed: (context, e) => fireEvent("action_failed", { action: context, code: failureCode(e) }),
    reportError: showReportableError,
  }
}
