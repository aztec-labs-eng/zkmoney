import type { OxideEnvTuple } from "@obsidion/core/types"
import type {
  OxideDeployment,
  OxideDeploymentTable,
  PinnedOxideDeployment,
} from "@obsidion/core/oxide"
import type { oxideEnvFor } from "../config/oxideTuple"

/**
 * The page's memoized manifest and chain reads, built once per page over its config: every session
 * of the page shares one manifest fetch, so the tuple and the table come from one republish.
 */
export interface PageChain {
  /** The pinned bridge's tuple. */
  oxideTuple(): Promise<OxideEnvTuple>
  /** The pinned deployment with every bridge. */
  oxideDeployment(): Promise<PinnedOxideDeployment>
  /** Fetches the deployment again on its next read, revalidating with the host from then on. */
  invalidateDeployment(): void
  /** The fee token's bridge, where registrations and metadata updates settle. */
  feeTokenBridgeTuple(): Promise<OxideEnvTuple>
  /** The pinned table's rows; `fresh` reads them again. */
  deploymentTable(opts?: { fresh?: boolean }): Promise<OxideDeploymentTable>
  /** The table a SIPA's forwarding table commits to. */
  sipaDeploymentTable(forwardingTable: string): Promise<OxideDeploymentTable>
  /** The retired rollups' tuples. */
  retiredRollupSources(): Promise<OxideEnvTuple[]>
  /** The manifests' other live deployments. */
  otherManifestSources(): Promise<OxideEnvTuple[]>
  /** Every bridge the manifests list; `fresh` fetches again. */
  manifestBridges(opts?: { fresh?: boolean }): Promise<OxideEnvTuple[]>
  /** Every deployment the manifest lists. */
  manifestDeployments(): Promise<OxideDeployment[]>
  /** The manifest tuple of `portal`. */
  portalTuple(portal: string, expectedGitSha?: string): Promise<OxideEnvTuple>
  /** The oxide env every onboarding rail builds. */
  oxideEnv(): ReturnType<typeof oxideEnvFor>
}
