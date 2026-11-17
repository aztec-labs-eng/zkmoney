import { memoryStore, retryPricing, useStore, type QueryState } from "@obsidion/front-core"
import { useSession } from "../../session/session"

const UNREAD = memoryStore<QueryState<never>>({ status: "pending" }).readonly
const valueIn = <T>(s: QueryState<T>) => (s.status === "ready" ? s.value : undefined)

/**
 * The sweep fee while `enabled`, and the schedule too while `schedule`: undefined while unread.
 * `failed` says the fee's last read failed.
 */
export function useRegistrationPricing(enabled: boolean, schedule = false) {
  const pricing = useSession()
  const { sweepFee, registrationSchedule } = pricing
  const fee = useStore(enabled ? sweepFee : UNREAD)
  const amounts = useStore(enabled && schedule ? registrationSchedule : UNREAD)
  return {
    sweepFee: valueIn(fee),
    schedule: valueIn(amounts),
    failed: fee.status === "failed",
    retry: () => retryPricing(pricing),
  }
}
