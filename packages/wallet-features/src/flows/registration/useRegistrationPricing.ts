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
} from "@zkmoney/front-core/headless"
import { useStore } from "@zkmoney/front-core/react"
import type { PastUser } from "../../registration/pastUser"
import { retryPricing, type RegistrationPricing } from "./registrationPricing"

const valueIn = <T>(s: QueryState<T>) => (s.status === "ready" ? s.value : undefined)

/**
 * The sweep fee while `enabled`, and the schedule too while `schedule`: undefined while unread.
 * `failed` says the fee's last read failed.
 */
export function useRegistrationPricing(
  pricing: Pick<Session, "sweepFee" | "registrationSchedule">,
  enabled: boolean,
  schedule = false,
) {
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

declare module "@zkmoney/front-core/headless" {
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
