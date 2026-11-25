import {
  memoryStore,
  type fundingTransfers,
  type PendingRegistrationRecord,
  type QueryState,
  type RegistrationFunding,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useState } from "react"

/**
 * Who funded the SIPA, with which token and tx and how much, read from the accepted tokens'
 * Transfer logs: the record only stamps the hash, and only once a tick has seen the deposit.
 *
 * Undefined while the read is out or has failed, so a gross priced off it waits rather than
 * reading as nothing funded; null once the read lands on an address nothing has reached.
 */
export function useFundingTransfer(
  session: { fundingTransfers: ReturnType<typeof fundingTransfers> },
  record: PendingRegistrationRecord | null,
) {
  const [unread] = useState(
    () =>
      memoryStore<QueryState<RegistrationFunding | null>>({ status: "pending", refreshing: false })
        .readonly,
  )
  const funding = useStore(record ? session.fundingTransfers.of(record) : unread)
  return funding.status === "ready" ? funding.value : undefined
}
