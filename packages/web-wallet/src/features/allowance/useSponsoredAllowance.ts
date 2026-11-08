import { useEffect } from "react"
import {
  SponsoredAllowanceStore,
  useAllowanceSnapshot,
  type AllowanceSnapshot,
  NO_SERVICE,
  serviceStatus,
  useStore,
} from "@obsidion/front-core"
import type { WebWalletConfig } from "../../config/env"
import { readSponsoredAllowance } from "./readAllowance"
import { readAllowanceUsage } from "./readAllowanceUsage"
import { signerKitOf, useSession } from "../../session/session"

// eslint-disable-next-line no-restricted-syntax -- ZKM-1629
const store = new SponsoredAllowanceStore()

/** The account and deployment the allowance belongs to; undefined while no account is signed in. */
function scopeKey(config: WebWalletConfig, account: string | undefined): string | undefined {
  if (!account) return undefined
  return [account, config.network, config.oxideProfile.portal, config.claimFpcAddress ?? ""].join(
    "|",
  )
}

/**
 * The signed-in account's sponsored-transaction allowance on the current deployment. A snapshot
 * that belongs to another account or deployment never renders: it reads as loading until this
 * scope's own read lands. An inactive consumer starts no read.
 */
export function useSponsoredAllowance(active = true): {
  snapshot: AllowanceSnapshot
  refresh: () => void
} {
  const session = useSession()
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const unlocked = useStore(session.account ?? NO_SERVICE, serviceStatus) === "ready"
  const contracts = useStore(session.contractService, serviceStatus) === "ready"
  const address = useStore(session.identity, (i) => i.value?.address)
  const key = scopeKey(session.page.config, unlocked ? address : undefined)

  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    if (!active) return
    if (!key || !walletBuilt || !contracts) {
      store.setScope(undefined)
      return
    }
    const deps = async () => ({ session, ...(await signerKitOf(session)) })
    store.setScope({
      key,
      read: async () => readSponsoredAllowance(await deps()),
      readUsage: async (read) => readAllowanceUsage(await deps(), read),
    })
  }, [active, key, session, walletBuilt, contracts])

  const snapshot = useAllowanceSnapshot(store)
  const current: AllowanceSnapshot = !key
    ? { status: "signed-out" }
    : "scope" in snapshot && snapshot.scope === key
    ? snapshot
    : { status: "loading", scope: key }
  return { snapshot: current, refresh: () => void store.refresh() }
}
