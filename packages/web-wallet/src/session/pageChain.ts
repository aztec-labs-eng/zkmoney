import type { OxideEnvTuple } from "@obsidion/core/types"
import type {
  OxideDeployment,
  OxideDeploymentTable,
  PinnedOxideDeployment,
} from "@obsidion/core/oxide"
import type {
  DeploymentScans,
  EnsClient,
  EnsNames,
  PortalCapacityKey,
  RegistryTagResolution,
  Resource,
  SkyFactoryPortals,
  SipaRecordRoute,
  SkySavings,
  TrackerRails,
} from "@obsidion/front-core"
import type {
  OxideTokenImmutables,
  PortalDomain,
  RegisteredTeeSigner,
  SipaPortalTerms,
  SwapOnWithdrawSimulator,
  WithdrawalExecutor,
  WithdrawalExecutorKind,
} from "@obsidion/sdk"
import type { Address, Hex, PublicClient } from "viem"
import type { webBroadcasterArtifact } from "../config/classArtifacts"
import type { WebWalletConfig } from "../config/env"
import type { OxideEnv } from "../config/oxideTuple"

/** A read a caller about to act on its value builds again now. */
export type Refreshable<T> = Resource<T> & { refresh(): void }

/**
 * The page's manifest and chain reads, lazy resources built once per page over its config: every
 * session of the page shares one manifest fetch, so the tuple and the table come from one republish.
 * A member that takes arguments is a keyed read: it returns one resource per key.
 */
export interface PageChain {
  /** The pinned bridge's tuple. */
  oxideTuple: Resource<OxideEnvTuple>
  /** The pinned deployment with every bridge. */
  oxideDeployment: Resource<PinnedOxideDeployment>
  /** Fetches the deployment again, revalidating with the host from then on. */
  invalidateDeployment(): void
  /** The fee token's bridge, where registrations and metadata updates settle. */
  feeTokenBridgeTuple: Resource<OxideEnvTuple>
  /** The pinned table's rows. */
  deploymentTable: Refreshable<OxideDeploymentTable>
  /** The table a SIPA's forwarding table commits to. */
  sipaDeploymentTable(forwardingTable: string): Resource<OxideDeploymentTable>
  /** The retired rollups' tuples. */
  retiredRollupSources: Resource<OxideEnvTuple[]>
  /** The manifests' other live deployments. */
  otherManifestSources: Resource<OxideEnvTuple[]>
  /** Every bridge the manifests list. */
  manifestBridges: Refreshable<OxideEnvTuple[]>
  /** Every deployment the manifest lists. */
  manifestDeployments: Resource<OxideDeployment[]>
  /** The manifest tuple of `portal`. */
  portalTuple(portal: string, expectedGitSha?: string): Resource<OxideEnvTuple>
  /** The oxide env every onboarding rail builds. */
  oxideEnv: Resource<OxideEnv>
  /** The immutables of the token `portal` binds. */
  tokenImmutables(portal: Address): Resource<OxideTokenImmutables>
  /** The published immutables of `token`, checked against its portal. */
  tokenImmutablesOf(token: string): Resource<OxideTokenImmutables>
  /**
   * The terms of the row a recorded SIPA's funds settle on: the row of `token`, the token they are
   * in, or the intent's settlement row while none is recorded.
   */
  sipaPortalTerms(route: SipaRecordRoute, token: string | undefined): Resource<SipaPortalTerms>
  /** `token`'s ERC-20 symbol and decimals, both immutable. */
  tokenMetadata(token: Address): Resource<{ symbol: string; decimals: number }>
  /** The portal's `TX_AMOUNT_CAP()`, read through `client` when the caller has one. */
  txAmountCap(portal: Address, client?: PublicClient): Resource<bigint>
  /** The cap of the pinned table's row for `token`; null where it has none. Kept for 30 s. */
  rowTxAmountCap(token: string): Resource<bigint | null>
  /** The pinned deployment's `TX_AMOUNT_CAP()`. */
  currentTxAmountCap: Resource<bigint>
  /** The capacity bucket new deposits of `rowToken`'s row fund, the pinned bridge's when unset. */
  capacityKey(rowToken?: string): Resource<PortalCapacityKey>
  /** The domain withdrawal messages of `portal` hash under. */
  portalDomain(portal: Address): Resource<PortalDomain>
  /** The manifest bridge that lists `token`. */
  bridgeOfToken(token: string): Resource<OxideEnvTuple>
  /** The terms of the withdrawal executor at `address`. */
  withdrawalExecutorAt(
    address: Address,
    kind?: WithdrawalExecutorKind,
  ): Resource<WithdrawalExecutor>
  /** The pinned deployment's plain withdrawal executor, checked to serve its portal. */
  activeWithdrawalExecutor: Resource<WithdrawalExecutor>
  /** The plain withdrawal executor of the deployment a paylink in `token` was made on. */
  paylinkExecutor(token: string): Resource<WithdrawalExecutor>
  /** The withdrawal subsidy the executor at `address` created. */
  executorSubsidyAt(address: Address): Resource<Address>
  /** The withdrawal tracker's L1 readers; null where the pinned tuple has no withdrawal rails. */
  withdrawalRails: Resource<TrackerRails | null>
  /** The swap-on-withdraw simulator over `tuple`'s escrow factory, executor and token. */
  swapSimulator(tuple: OxideEnvTuple): Resource<SwapOnWithdrawSimulator>
  /** The portals a Sky escrow factory's escrows deposit into. */
  skyFactoryPortalsAt(factory: Address): Resource<SkyFactoryPortals>
  /** The co-signer of `token`'s deployment. */
  teeSignerOfToken(token: string): Resource<RegisteredTeeSigner>
  /** The co-signer of `fleet` for `portal`'s domain: one per fleet and domain. */
  connectFleetSigner(fleet: string, portal: Hex): Resource<RegisteredTeeSigner>
  /** Sky savings on the pinned deployment; null where it names none. */
  skySavings: Resource<SkySavings | null>
  /** The Savings bridge; null where the pinned deployment has none. */
  savingsTuple: Resource<OxideEnvTuple | null>
  broadcasterArtifact: ReturnType<typeof webBroadcasterArtifact>
  /** `tag`'s Registry resolution; a demand once it settles reads again. */
  tagResolution(tag: string): Resource<RegistryTagResolution>
  /** The Aztec major of the retired rollup at `address`; null for the active or an unknown one. */
  retiredRollupMajor(address: string): Resource<string | null>
  /** The L1's ENS client, or null when that chain has no ENS registry (a local chain). */
  ensClient(): EnsClient | null
  /** ENS primary names over {@link ensClient}, read once per address. */
  ensName: EnsNames
  /** Each deployment's start block and operator records, shared by every scan of the page. */
  scans: DeploymentScans
}

/** What a page-wide read takes: the page's config and its memoized reads. */
export interface PageFacts {
  config: WebWalletConfig
  chain: PageChain
}
