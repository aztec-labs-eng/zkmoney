import type { OxideEnvTuple } from "@obsidion/core/types"
import type {
  ChainFacts,
  ChainReads,
  PortalCapacityKey,
  RegistryTagResolution,
  QueryEntry,
  Service,
  BridgeOutTracking,
  TrackerRails,
} from "@obsidion/front-core"
import type {
  BridgeOutProviderId,
  RegisteredTeeSigner,
  SwapOnWithdrawSimulator,
  WithdrawalExecutor,
  WithdrawalExecutorKind,
} from "@obsidion/sdk"
import type { Address, Hex, PublicClient } from "viem"
import type { WebWalletConfig } from "../config/env"
import type { OxideEnv } from "../config/oxideTuple"

/**
 * The page's manifest and chain reads, queries built once per page over its config: its
 * {@link ChainFacts}, its {@link ChainReads} and the reads only the web wallet makes. A member
 * that takes arguments is a keyed read: it returns one entry per key.
 */
export interface PageChain extends ChainFacts, ChainReads {
  /** An L1 client over the page's chain and RPC. */
  l1Client(): PublicClient
  /** The oxide env every onboarding rail builds. */
  oxideEnv: QueryEntry<OxideEnv>
  /** The capacity bucket new deposits of `rowToken`'s row fund, the pinned bridge's when unset. */
  capacityKey(rowToken?: string): QueryEntry<PortalCapacityKey>
  /** The terms of the withdrawal executor at `address`. */
  withdrawalExecutorAt(
    address: Address,
    kind?: WithdrawalExecutorKind,
  ): QueryEntry<WithdrawalExecutor>
  /** The pinned deployment's stablecoin withdrawal executor, checked to serve its portal. */
  activeWithdrawalExecutor: QueryEntry<WithdrawalExecutor>
  /** The stablecoin withdrawal executor of the deployment a paylink in `token` was made on. */
  paylinkExecutor(token: string): QueryEntry<WithdrawalExecutor>
  /** The deployment a paylink in `token` was made on, which its claim burns on. */
  paylinkTuple(token: string): QueryEntry<OxideEnvTuple>
  /** The portal the withdrawal executor at `address` serves. */
  executorPortalAt(address: Address): QueryEntry<Address>
  /** The withdrawal subsidy the executor at `address` created. */
  executorSubsidyAt(address: Address): QueryEntry<Address>
  /** The bridge-out `provider`, one per page; null where the profile does not configure it. */
  bridgeOut(provider: BridgeOutProviderId): BridgeOutTracking | null
  /** The withdrawal tracker's L1 readers; null where the pinned tuple has no withdrawal rails. */
  withdrawalRails(): Service<TrackerRails | null>
  /** The swap-on-withdraw simulator over `tuple`'s escrow factory, executor and token. */
  swapSimulator(tuple: OxideEnvTuple): Service<SwapOnWithdrawSimulator>
  /** The co-signer of `token`'s deployment. */
  teeSignerOfToken(token: string): Promise<RegisteredTeeSigner>
  /** The co-signer of `fleet` for `portal`'s domain: one per fleet and domain. */
  connectFleetSigner(fleet: string, portal: Hex): Service<RegisteredTeeSigner>
  /** `tag`'s Registry resolution; a read once it settles reads again. */
  tagResolution(tag: string): QueryEntry<RegistryTagResolution>
  /** The Aztec major of the retired rollup at `address`; null for the active or an unknown one. */
  retiredRollupMajor(address: string): QueryEntry<string | null>
}

/** What a page-wide read takes: the page's config and its memoized reads. */
export interface PageFacts {
  config: WebWalletConfig
  chain: PageChain
}
