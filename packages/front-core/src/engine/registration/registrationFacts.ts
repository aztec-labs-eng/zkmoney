import type { Network } from "@obsidion/core/constants"
import type { OxideEnvProfile, OxideEnvTuple } from "@obsidion/core/types"
import type { PublicClient } from "viem"
import type { ChainFacts } from "../../oxide/chainFacts"
import type { createRegistrationSipaDeriver } from "../../oxide/oxideRegistrationDeps"
import type { WalletPlatform } from "../page/page"
import type { PageChainCore } from "../page/pageChain"
import { WalletError } from "../errors"
import type { QueryEntry } from "../runtime/query"

export type RegistrationOxideEnv = Parameters<typeof createRegistrationSipaDeriver>[0]

export interface RegistrationChain extends Pick<ChainFacts, "oxideTuple"> {
  l1Client(): PublicClient
  oxideEnv: QueryEntry<RegistrationOxideEnv>
}

export interface RegistrationFacts {
  chain: RegistrationChain
}

export interface RegistrationConfig {
  network: Network
  l1ChainId: number
  oxideProfile: Pick<OxideEnvProfile, "portal">
  accountServiceUrl: string
  accountServiceTestMode: boolean
  sourceRollups?: readonly { nodeUrl: string; contracts: unknown }[]
  sourceRollupNodes?: ReadonlyMap<string, string>
}

export interface RegistrationPageChain
  extends RegistrationChain,
    Pick<
      PageChainCore,
      | "retiredRollupSources"
      | "manifestDeployments"
      | "feeTokenBridgeTuple"
      | "sipaDeploymentTable"
      | "broadcasterArtifact"
      | "l1MulticallClient"
      | "nodeGenerations"
    > {}

export interface RegistrationPage {
  config: RegistrationConfig
  chain: RegistrationPageChain
  platform: Pick<WalletPlatform, "errors" | "generations">
}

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
