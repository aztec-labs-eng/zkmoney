import {
  UNREAD,
  type fundingTransfers,
  type PendingRegistrationRecord,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

export function useFundingTransfer(
  session: { fundingTransfers: ReturnType<typeof fundingTransfers> },
  record: PendingRegistrationRecord | null,
) {
  const funding = useStore(record ? session.fundingTransfers.of(record) : UNREAD)
  return funding.status === "ready" ? funding.value : undefined
}
