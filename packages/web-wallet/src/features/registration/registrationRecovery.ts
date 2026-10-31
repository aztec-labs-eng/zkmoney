/** The session's refund recovery over the browser's L1 reads, and the view's refund read. */
import { useEffect, useSyncExternalStore } from "react"
import {
  bestEffort,
  createRegistrationRecovery,
  loadRecords,
  selectSipaDeposit,
  useStore,
  type PendingRegistrationRecord,
  type RegistrationRecovery,
  type RegistrationRecoveryDeps,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { useSession } from "../../session/session"
import { loadDepositTokens, sipaFundingTokens, tokenMetadata } from "../sipa/loadDepositFacts"
import { admissionFloor, refundedEntry } from "./admission"
import { healRegistrationDeposits, type RegistrationSeedStores } from "./registrationDepositSeed"

export function registrationRecovery(
  own: RegistrationSeedStores & Pick<RegistrationRecoveryDeps, "registrations" | "sipaDeposits">,
): RegistrationRecovery {
  return createRegistrationRecovery({
    registrations: own.registrations,
    sipaDeposits: own.sipaDeposits,
    l1: () => l1PublicClient(getConfig()),
    fundingTokens: (fee) => sipaFundingTokens(getConfig(), fee, "registration"),
    // The listed decimals when the table reads, the token's own otherwise: a failed table read
    // must not leave a confirmed refund unsized.
    decimalsOf: async (token) => {
      const config = getConfig()
      const listed = await bestEffort("unknown", loadDepositTokens(config, "registration"))
      const row = listed?.options.find((t) => t.address.toLowerCase() === token.toLowerCase())
      return row?.decimals ?? (await tokenMetadata(config, token)).decimals
    },
    admissionFloor,
    entryFor: refundedEntry,
    heal: (networkId) => healRegistrationDeposits(own, getConfig(), networkId),
  })
}

export function useRegistrationRefunded(record: PendingRegistrationRecord | null): boolean {
  const { sipaDeposits, registrations, registrationRecovery: recovery } = useSession()
  const { view } = sipaDeposits
  // Each change to the rail's record is reconciled, so the refund it shows is remembered.
  const deposit = useStore(view, (state) =>
    record === null ? null : selectSipaDeposit(state, record.sipaAddress) ?? null,
  )
  useEffect(() => {
    if (record === null) return
    void loadRecords(view)
      .then(() => recovery.reconcile(record))
      .catch((err) => console.warn("registration refund reconcile failed", err))
  }, [view, record, deposit, recovery])
  return useSyncExternalStore(
    (notify) => {
      const offDeposits = view.subscribe(notify)
      const offRecords = registrations.view.subscribe(notify)
      return () => {
        offDeposits()
        offRecords()
      }
    },
    () => record !== null && recovery.refunded(record),
  )
}
