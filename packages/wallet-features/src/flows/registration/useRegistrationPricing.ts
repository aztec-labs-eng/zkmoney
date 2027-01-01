/** The session's registration pricing, for views; the queries are wallet-features'. */
import {
  UNREAD,
  type PendingRegistrationRecord,
  type QueryState,
  type Session,
  type fundingTransfers,
  type SignupStash,
  type createSubscriptionChecks,
  type RailQuery,
  type RegistrationRecovery,
  type ReadonlyStore,
  type RegistrationAskFacts,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { PastUser } from "../../registration/pastUser"
import { retryPricing, type RegistrationPricing } from "./registrationPricing"

const valueIn = <T>(s: QueryState<T>) => (s.status === "ready" ? s.value : undefined)

/** The row's fee while `enabled`, and the schedule too while `schedule`: undefined while unread. */
export function useRegistrationPricing(
  pricing: Pick<Session, "registrationRowFee" | "registrationSchedule">,
  enabled: boolean,
  schedule = false,
) {
  const { registrationRowFee, registrationSchedule } = pricing
  const fee = useStore(enabled ? registrationRowFee : UNREAD)
  const amounts = useStore(enabled && schedule ? registrationSchedule : UNREAD)
  return {
    rowFee: valueIn(fee),
    schedule: valueIn(amounts),
    retry: () => retryPricing(pricing),
  }
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts extends RegistrationPricing {
    signup: SignupStash
    pastUser: PastUser
    confirmTag: (record: Pick<PendingRegistrationRecord, "sipaAddress">) => Promise<void>
    registrationRecovery: RegistrationRecovery
    fundingTransfers: ReturnType<typeof fundingTransfers>
    railPending: RailQuery
    subscriptionChecks: ReturnType<typeof createSubscriptionChecks>
    /** What the open registration's ask is priced from; `selectRegistrationAsk` prices it. */
    registrationAsk: ReadonlyStore<RegistrationAskFacts | null>
  }
}
