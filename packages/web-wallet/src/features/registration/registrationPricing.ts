/** The session's registration pricing, for views; the queries are wallet-features'. */
import {
  memoryStore,
  type PendingRegistrationRecord,
  type QueryState,
  type Task,
  type fundingTransfers,
  type SignupStash,
  type createSubscriptionChecks,
  type RailQuery,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  retryPricing,
  type RegistrationPricing,
} from "@obsidion/wallet-features/engine/registration/registrationPricing"
import { useSession } from "../../session/session"
import type { PastUser } from "./pastUser"
import type { registrationRecovery } from "./registrationRecovery"

const UNREAD = memoryStore<QueryState<never>>({ status: "pending", refreshing: false }).readonly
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

declare module "@obsidion/front-core" {
  interface SessionParts extends RegistrationPricing {
    signup: SignupStash
    pastUser: PastUser
    confirmTag: (record: Pick<PendingRegistrationRecord, "sipaAddress">) => Promise<void>
    registrationRecovery: ReturnType<typeof registrationRecovery>
    fundingTransfers: ReturnType<typeof fundingTransfers>
    railPending: RailQuery
    subscriptionChecks: ReturnType<typeof createSubscriptionChecks>
  }
  interface SessionTasks {
    registrationIdentity: Task
    registrationRefunds: Task
  }
}
