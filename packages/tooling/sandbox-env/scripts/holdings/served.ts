/**
 * What the sandbox's config service serves a wallet: its profile's current version, the deployment
 * that version pins, and the Savings holdings and Invest assets the two list.
 */
import {
  fetchConfigProfile,
  resolveVersion,
  toContractServiceConfig,
  type ConfigProfile,
} from "@obsidion/config-client"
import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  loadOxideDeployment,
  holdingCatalog,
  investCatalog,
  pinnedHoldings,
  type DeploymentHoldings,
  type Holding,
  type OxideBridge,
  type OxideDeployment,
} from "@obsidion/core/oxide"
import type { ContractServiceConfig, OxideEnvProfile } from "@obsidion/core/types"

export interface Served {
  nodeUrl: string
  l1RpcUrl: string
  /** The Obsidion contracts the profile names, as a contract service takes them. */
  contracts: ContractServiceConfig
  /** Where the profile points for the deployment. */
  oxide: OxideEnvProfile
  deployment: OxideDeployment
  /** Main's bridge: the one the profile pins. */
  main: OxideBridge
  holdings: DeploymentHoldings
  /** The holding ids the profile lists, in its order; undefined where it carries no list. */
  listed: readonly string[] | undefined
  /** The Invest asset ids the profile lists, in its order. */
  invest: readonly string[] | undefined
}

/** The sandbox's profile, unless `CONFIG_PROFILE_URL` names another. */
export const servedProfileUrl = (env: NodeJS.ProcessEnv = process.env) =>
  env.CONFIG_PROFILE_URL ?? "http://localhost:8083/profiles/sandbox.json"

export async function readServed(profileUrl: string): Promise<Served> {
  let profile: ConfigProfile
  try {
    profile = await fetchConfigProfile(profileUrl)
  } catch (cause) {
    throw new WalletError("config.invalid", `no sandbox config at ${profileUrl}: is it up?`, {
      cause,
    })
  }
  const { version } = resolveVersion(profile)
  const { deployment, pinned } = await loadOxideDeployment({
    manifestUrl: version.oxide.manifestUrl,
    portal: version.oxide.portal,
    network: Network.SANDBOX,
  })
  return {
    nodeUrl: version.nodeUrl,
    l1RpcUrl: version.l1RpcUrl,
    contracts: toContractServiceConfig(profile),
    oxide: version.oxide,
    deployment,
    main: pinned,
    holdings: pinnedHoldings(
      { deployment, pinned },
      version.portals?.savings,
      version.portals?.invest,
    ),
    listed: version.holdings,
    invest: version.invest,
  }
}

/** The holdings that take a move in: the profile's Savings, then its Invest assets. */
export const listedHoldings = ({
  holdings,
  listed,
  invest,
}: Pick<Served, "holdings" | "listed" | "invest">): Holding[] => [
  ...holdingCatalog(holdings, listed).holdings,
  ...investCatalog(holdings, invest).holdings,
]
