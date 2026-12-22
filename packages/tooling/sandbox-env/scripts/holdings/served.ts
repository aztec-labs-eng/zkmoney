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
  pinnedHoldings,
  type DeploymentHoldings,
  type OxideBridge,
  type OxideDeployment,
} from "@obsidion/core/oxide"
import type { ContractServiceConfig, OxideEnvProfile } from "@obsidion/core/types"

export interface Served {
  nodeUrl: string
  l1RpcUrl: string
  contracts: ContractServiceConfig
  oxide: OxideEnvProfile
  deployment: OxideDeployment
  main: OxideBridge
  holdings: DeploymentHoldings
  listed: readonly string[] | undefined
}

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
    holdings: pinnedHoldings({ deployment, pinned }),
    listed: version.holdings,
  }
}
