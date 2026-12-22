import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  l1PublicClient,
  portalContract,
  type NodeGenerations,
  type PageChainConfig,
} from "@obsidion/front-core/headless"
import {
  detectHistoricDeployments,
  TokenService,
  type ObsidionAccount,
  type ObsidionWallet,
  type RegisteredTeeSigner,
} from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"

type SourceNodes = { sourceRollupNodes?: ReadonlyMap<string, string> }

export type TeeSigners = { teeSignerOfToken(token: string): Promise<RegisteredTeeSigner> }

export async function findHistoricTuple(
  config: Pick<PageChainConfig, "oxideProfile" | "network" | "l1Chain" | "l1RpcUrl"> & SourceNodes,
  tokenAddress: string,
) {
  const { historic } = await detectHistoricDeployments({
    ...config.oxideProfile,
    network: config.network,
    publicClient: l1PublicClient(config),
    sourcePortals: new Set(config.sourceRollupNodes?.keys()),
  })
  return historic.find((t) => t.l2Token.toLowerCase() === tokenAddress.toLowerCase()) ?? null
}

export async function isReadableSource(
  {
    config,
    chain,
  }: {
    config: SourceNodes
    chain: { nodeGenerations: Pick<NodeGenerations, "isOther">; l1Client(): PublicClient }
  },
  current: OxideEnvTuple,
  historic: OxideEnvTuple,
): Promise<boolean> {
  if (historic.rollupVersion === current.rollupVersion) return true
  const nodeUrl = config.sourceRollupNodes?.get(historic.portal.toLowerCase())
  if (!nodeUrl || !(await chain.nodeGenerations.isOther(nodeUrl))) return true
  return portalContract(chain.l1Client(), historic.portal as Address).isFrozen()
}

export async function historicTokenContext(
  chain: TeeSigners,
  wallet: ObsidionWallet,
  account: ObsidionAccount,
  historic: OxideEnvTuple,
): Promise<{ tokenService: TokenService; teeSigner: RegisteredTeeSigner }> {
  const teeSigner = await historicTeeSigner(chain, historic)
  const tokenService = await TokenService.create(
    wallet,
    account,
    AztecAddress.fromStringUnsafe(historic.l2Token),
    teeSigner,
  )
  return { tokenService, teeSigner }
}

export function historicTeeSigner(chain: TeeSigners, historic: OxideEnvTuple) {
  return chain.teeSignerOfToken(historic.l2Token)
}
