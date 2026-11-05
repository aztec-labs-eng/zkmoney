import type { OxideEnvTuple } from "@obsidion/core/types"
import type {
  OxideDeployment,
  OxideDeploymentTable,
  PinnedOxideDeployment,
} from "@obsidion/core/oxide"
import type { EnsClient, SkyFactoryPortals, SkySavings } from "@obsidion/front-core"
import type {
  OxideTokenImmutables,
  PortalDomain,
  RegisteredTeeSigner,
  WithdrawalExecutor,
  WithdrawalExecutorKind,
} from "@obsidion/sdk"
import type { Address, Hex, PublicClient } from "viem"
import type { webBroadcasterArtifact } from "../config/classArtifacts"
import type { WebWalletConfig } from "../config/env"
import type { OxideEnv } from "../config/oxideTuple"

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
  oxideEnv(): Promise<OxideEnv>
  /** The immutables of the token `portal` binds. */
  tokenImmutables(portal: Address): Promise<OxideTokenImmutables>
  /** The published immutables of `token`, checked against its portal. */
  tokenImmutablesOf(token: string): Promise<OxideTokenImmutables>
  /** The portal's `TX_AMOUNT_CAP()`, read through `client` when the caller has one. */
  txAmountCap(portal: Address, client?: PublicClient): Promise<bigint>
  /** The pinned deployment's `TX_AMOUNT_CAP()`. */
  currentTxAmountCap(): Promise<bigint>
  /** The domain withdrawal messages of `portal` hash under. */
  portalDomain(portal: Address): Promise<PortalDomain>
  /** The manifest bridge that lists `token`. */
  bridgeOfToken(token: string): Promise<OxideEnvTuple>
  /** The terms of the withdrawal executor at `address`. */
  withdrawalExecutorAt(address: Address, kind?: WithdrawalExecutorKind): Promise<WithdrawalExecutor>
  /** The withdrawal subsidy the executor at `address` created. */
  executorSubsidyAt(address: Address): Promise<Address>
  /** The portals a Sky escrow factory's escrows deposit into. */
  skyFactoryPortalsAt(factory: Address): Promise<SkyFactoryPortals>
  /** The co-signer of `token`'s deployment. */
  teeSignerOfToken(token: string): Promise<RegisteredTeeSigner>
  /** The co-signer of `fleet` for `portal`'s domain: one per fleet and domain. */
  connectFleetSigner(fleet: string, portal: Hex): Promise<RegisteredTeeSigner>
  /** Sky savings on the pinned deployment; undefined where it names none. */
  skySavings(): Promise<SkySavings | undefined>
  /** The Savings bridge; undefined where the pinned deployment has none. */
  savingsTuple(): Promise<OxideEnvTuple | undefined>
  broadcasterArtifact: ReturnType<typeof webBroadcasterArtifact>
  /** The L1's ENS client, or null when that chain has no ENS registry (a local chain). */
  ensClient(): EnsClient | null
}

/** What a page-wide read takes: the page's config and its memoized reads. */
export interface PageFacts {
  config: WebWalletConfig
  chain: PageChain
}
