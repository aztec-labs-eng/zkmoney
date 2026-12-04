import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  verifiedRoutes,
  type OxideDeployment,
  type PinnedOxideDeployment,
  type VerifiedRoutes,
} from "@obsidion/core/oxide"
import type { ObsidionAccount } from "@obsidion/sdk"
import type { ChainFacts } from "../../oxide/chainFacts"
import { bestEffortSync } from "../errors"
import type { QueryState } from "../runtime/query"
import type { Service } from "../runtime/service"
import type { CorePage } from "../session/session"
import type { RecordSet } from "../store/persistentStore"
import { derived, memoryStore, type ReadonlyStore } from "../store/store"
import { balanceScope, type BalanceEntry } from "./balances"

/** The Verified account: the same account's funds in the verified bridge's L2 token. */
export interface VerifiedLine {
  /** The token the balance store keeps the funds under. */
  token: string
  /** What the account holds of it; undefined until the balance store reads it. */
  atomic: bigint | undefined
  /** When that read resolved, ms. */
  readAt?: number
  /** The token's decimals, as its bridge publishes them. */
  decimals: number
}

/** A visitor's: it holds no Verified account. */
export const NO_VERIFIED: ReadonlyStore<VerifiedLine | null> = memoryStore<VerifiedLine | null>(
  null,
).readonly

/**
 * What the features document's `verifiedPortal` says of the Verified account: the feature it binds,
 * and the service domain and dev mode its zkPassport requests name.
 */
export interface VerifiedPortalProfile {
  oxide: { verified: string }
  domain: string
  devMode?: boolean
}

/**
 * The verified bridge that `portal` binds in the deployment. None while the document has no portal
 * or the deployment lists no such feature, and for a malformed one, which never hides the rest of
 * the wallet.
 */
export function selectVerifiedRoutes(
  deployment: OxideDeployment,
  portal: VerifiedPortalProfile | undefined,
): VerifiedRoutes | undefined {
  const feature = portal && deployment.features?.find(({ id }) => id === portal.oxide.verified)
  return (
    feature &&
    bestEffortSync("config.invalid", () => verifiedRoutes(deployment, feature), undefined)
  )
}

/** The account's Verified line: none without a verified bridge or an account. */
export function selectVerifiedLine(
  routes: VerifiedRoutes | undefined,
  balances: RecordSet<BalanceEntry>,
  scope: string | undefined,
): VerifiedLine | null {
  if (!routes || scope === undefined) return null
  const token = routes.bridge.l2Token
  const entry = balances.records.find(
    (e) => e.scope === scope && e.token.toLowerCase() === token.toLowerCase(),
  )
  return {
    token,
    atomic: entry?.atomic,
    readAt: entry?.readAt,
    decimals: routes.bridge.tuple.l2TokenImmutables?.decimals ?? DEFAULT_DECIMALS,
  }
}

const sameLine = (a: VerifiedLine | null, b: VerifiedLine | null) =>
  a?.token === b?.token &&
  a?.atomic === b?.atomic &&
  a?.readAt === b?.readAt &&
  a?.decimals === b?.decimals

const ready = <T>(state: QueryState<T>) => (state.status === "ready" ? state.value : undefined)

/** What the Verified line reads of its page. */
export interface VerifiedPage {
  config: Pick<CorePage["config"], "network"> & {
    features: { verifiedPortal?: VerifiedPortalProfile }
  }
  chain: Pick<ChainFacts, "oxideDeployment">
}

/** The session's Verified line, rebuilt as the deployment, the account and its balances change. */
export function verifiedLine(
  page: VerifiedPage,
  account: Service<ObsidionAccount>,
  balances: { view: ReadonlyStore<RecordSet<BalanceEntry>> },
): ReadonlyStore<VerifiedLine | null> {
  const routes = derived(
    [page.chain.oxideDeployment],
    (state: QueryState<PinnedOxideDeployment>) => {
      const pinned = ready(state)
      return pinned && selectVerifiedRoutes(pinned.deployment, page.config.features.verifiedPortal)
    },
  )
  return derived(
    [routes, balances.view, account] as const,
    (routes, balances, owner) =>
      selectVerifiedLine(
        routes,
        balances,
        owner.status === "ready"
          ? balanceScope(page.config.network, owner.value.getCompleteAddress().toString())
          : undefined,
      ),
    sameLine,
  )
}
