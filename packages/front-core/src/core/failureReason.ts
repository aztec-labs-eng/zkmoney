import { PaylinkActionEnum } from "@obsidion/core/constants"
import type { Transaction } from "../types"

export const INTERRUPTED_ERRORS = {
  send: "The tab closed before it was sent. The amount is still in your balance.",
  paylinkCreate: "The tab closed before the link was funded. The amount is still in your balance.",
  paylinkClaim: "The tab closed before your claim was sent. The link can still be claimed.",
  other: "The tab closed before it was sent.",
} as const

type Failed = Pick<Transaction, "status" | "action" | "failure" | "reorgEpoch" | "blockNumber">

function interruptedErrorFor(tx: Failed): string {
  if (tx.action === "send") return INTERRUPTED_ERRORS.send
  if (tx.action === PaylinkActionEnum.PAY) return INTERRUPTED_ERRORS.paylinkCreate
  if (tx.action === PaylinkActionEnum.CLAIM) return INTERRUPTED_ERRORS.paylinkClaim
  return INTERRUPTED_ERRORS.other
}

const FAILED_ERRORS: Partial<Record<string, string>> = {
  send: "It didn't go through. The amount is still in your balance.",
  [PaylinkActionEnum.PAY]: "It didn't go through. The amount is still in your balance.",
  [PaylinkActionEnum.CLAIM]: "It didn't go through.",
}

export const REORGED_ERROR = "Reverted by the network."

const REORGED_ERRORS: Partial<Record<string, string>> = {
  receive: `${REORGED_ERROR} It isn't in your balance.`,
  send: `${REORGED_ERROR} The amount is still in your balance.`,
  [PaylinkActionEnum.PAY]: `${REORGED_ERROR} The amount is still in your balance.`,
}

export function failureReason(tx: Failed): string | undefined {
  if (tx.status !== "failed") return
  if (tx.failure?.code === "tx.interrupted") return interruptedErrorFor(tx)
  if ((tx.reorgEpoch ?? 0) > 0 && tx.blockNumber !== undefined) {
    return REORGED_ERRORS[tx.action] ?? REORGED_ERROR
  }
  return FAILED_ERRORS[tx.action]
}
