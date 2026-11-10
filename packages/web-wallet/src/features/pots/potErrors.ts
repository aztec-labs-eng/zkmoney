import { showReportableError } from "../../errors/errorModal"
import { isFlowCancelled } from "../operations/operations"

/** Shows why a pot action failed. A closed passkey prompt or a cancel sent nothing, so it shows none. */
export function reportPotError(e: unknown, context: string): void {
  if (!isFlowCancelled(e)) showReportableError(e, context)
}
