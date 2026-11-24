import { useSyncExternalStore } from "react"
import {
  approvalAsk,
  type ApprovalAsk,
} from "@obsidion/wallet-features/flows/migration/approvalGate"

/** The approval the upgrade's passkey prompt waits for; null while none waits. */
export function useApprovalAsk(): ApprovalAsk | null {
  return useSyncExternalStore(approvalAsk.subscribe, approvalAsk.get)
}
