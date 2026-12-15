import {
  UNREAD,
  type fundingTransfers,
  type PendingRegistrationRecord,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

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
  const funding = useStore(record ? session.fundingTransfers.of(record) : UNREAD)
  return funding.status === "ready" ? funding.value : undefined
}
