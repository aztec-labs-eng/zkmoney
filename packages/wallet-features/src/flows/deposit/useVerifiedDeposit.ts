import { useMemo } from "react"
import type { Address } from "viem"
import type { PinnedOxideDeployment } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  selectVerifiedRoutes,
  UNREAD,
  type DepositTokenOption,
  type QueryEntry,
  type VerifiedPortalProfile,
  verifiedSipaSet,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

/** What the hook reads of the page: the deployment, the portal's profile and a token's metadata. */
export interface VerifiedDepositSession {
  page: {
    config: { features: { verifiedPortal?: VerifiedPortalProfile } }
    chain: {
      oxideDeployment: QueryEntry<PinnedOxideDeployment>
      tokenMetadata(token: Address): QueryEntry<{ symbol: string; decimals: number }>
    }
  }
}

/** What a deposit into the Verified account is made of. */
export interface VerifiedDeposit {
  /** The verified bridge's coin on L1, the one a verified address takes. */
  coin: DepositTokenOption
  /** The most one deposit takes under the bridge's tier, raw units of the coin. */
  limit: bigint
  /** The verified SIPA set its addresses are pooled under. */
  set: OxideEnvTuple
}

export interface VerifiedDepositRead {
  /** Undefined until read. */
  deposit?: VerifiedDeposit
  /** The read failed, or the deployment lists no verified bridge. */
  failed: boolean
  /** Reads again now. */
  retry: () => void
}

/** The verified bridge's coin and limit, with the read's loading and failure states. */
export function useVerifiedDeposit({ page }: VerifiedDepositSession): VerifiedDepositRead {
  const deployment = useStore(page.chain.oxideDeployment)
  const loaded = deployment.status === "ready" ? deployment.value.deployment : undefined
  const portal = page.config.features.verifiedPortal
  const routes = useMemo(() => loaded && selectVerifiedRoutes(loaded, portal), [loaded, portal])
  const token = routes?.bridge.underlying as Address | undefined
  const metadata = token ? page.chain.tokenMetadata(token) : undefined
  const meta = useStore(metadata ?? UNREAD)
  const limit = routes?.bridge.verification.depositLimit
  const set = useMemo(() => routes && verifiedSipaSet(routes), [routes])
  const deposit = useMemo(
    () =>
      token && meta.status === "ready" && limit !== undefined && set
        ? {
            coin: { address: token, settlesIn: token, swapped: false, ...meta.value },
            limit: BigInt(limit),
            set,
          }
        : undefined,
    [token, meta, limit, set],
  )
  return {
    deposit,
    failed:
      deployment.status === "failed" ||
      meta.status === "failed" ||
      (!routes && deployment.status === "ready"),
    retry: () => {
      page.chain.oxideDeployment.refresh()
      metadata?.refresh()
    },
  }
}
