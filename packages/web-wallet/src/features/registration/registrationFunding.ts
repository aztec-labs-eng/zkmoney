import {
  memoryStore,
  type PendingRegistrationRecord,
  type QueryState,
  type RegistrationFunding,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"

const UNREAD = memoryStore<QueryState<RegistrationFunding | null>>({
  status: "pending",
  refreshing: false,
}).readonly

/**
 * Who funded the SIPA, with which token and tx and how much, read from the accepted tokens'
 * Transfer logs: the record only stamps the hash, and only once a tick has seen the deposit.
 *
 * Undefined while the read is out or has failed, so a gross priced off it waits rather than
 * reading as nothing funded; null once the read lands on an address nothing has reached.
 */
export function useFundingTransfer(record: PendingRegistrationRecord | null) {
  const { fundingTransfers } = useSession()
  const funding = useStore(record ? fundingTransfers.of(record) : UNREAD)
  return funding.status === "ready" ? funding.value : undefined
}
