import { useSyncExternalStore } from "react"
import { approvalAsk, type ApprovalAsk } from "./approvalGate"

export function useApprovalAsk(): ApprovalAsk | null {
  return useSyncExternalStore(approvalAsk.subscribe, approvalAsk.get)
}
