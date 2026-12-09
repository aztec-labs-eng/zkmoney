/**
 * What registration's reads take from the page: the pinned tuple, the page's L1 client and the
 * oxide env every onboarding rail builds. The web's page holds them as they are.
 */
import type { Network } from "@obsidion/core/constants"
import type { OxideEnvProfile, OxideEnvTuple } from "@obsidion/core/types"
import type { PublicClient } from "viem"
import type { ChainFacts } from "../../oxide/chainFacts"
import type { createRegistrationSipaDeriver } from "../../oxide/oxideRegistrationDeps"
import type { WalletPlatform } from "../page/page"
import type { PageChainCore } from "../page/pageChain"
import { WalletError } from "../errors"
import type { QueryEntry } from "../runtime/query"

/** The oxide env a registration's address derives under, and the L1 client it was read through. */
export type RegistrationOxideEnv = Parameters<typeof createRegistrationSipaDeriver>[0]

/** The page's chain reads a registration takes. */
export interface RegistrationChain extends Pick<ChainFacts, "oxideTuple"> {
  /** An L1 client over the page's chain and RPC. */
  l1Client(): PublicClient
  /** The oxide env every onboarding rail builds. */
  oxideEnv: QueryEntry<RegistrationOxideEnv>
}

/** What a registration read takes: the page's chain reads. */
export interface RegistrationFacts {
  chain: RegistrationChain
}

/** The config the ClaimFPC rail and registration's adapters read. */
export interface RegistrationConfig {
  network: Network
  l1ChainId: number
  oxideProfile: Pick<OxideEnvProfile, "portal">
  accountServiceUrl: string
  accountServiceTestMode: boolean
  /** The retired rollups a sign-in admits, each with the node and contracts it is read through. */
  sourceRollups?: readonly { nodeUrl: string; contracts: unknown }[]
  /** Each retired rollup's node, by its portal. */
  sourceRollupNodes?: ReadonlyMap<string, string>
}

/** The page's chain reads the ClaimFPC rail and registration's adapters take. */
export interface RegistrationPageChain
  extends RegistrationChain,
    Pick<
      PageChainCore,
      | "retiredRollupSources"
      | "manifestDeployments"
      | "feeTokenBridgeTuple"
      | "sipaDeploymentTable"
      | "broadcasterArtifact"
      | "sponsoredRelay"
      | "tokenMetadata"
      | "l1MulticallClient"
      | "nodeGenerations"
    > {}

/**
 * What the ClaimFPC rail and registration's adapters read of the page: its config, its chain reads
 * and the platform's errors and generation bundles. A front's page holds them as
 * they are, so a Task types its page as the session's and this.
 */
export interface RegistrationPage {
  config: RegistrationConfig
  chain: RegistrationPageChain
  platform: Pick<WalletPlatform, "errors" | "generations">
}

/**
 * Read a manifest field a rail cannot run without — a thin manifest fails
 * here, naming the field, instead of as a TypeError deep in the flow.
 */
export function requireTupleField<K extends keyof OxideEnvTuple>(
  tuple: OxideEnvTuple,
  field: K,
): NonNullable<OxideEnvTuple[K]> {
  const value = tuple[field]
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    throw new WalletError("config.invalid", `oxide manifest lacks ${String(field)}`)
  }
  return value
}
