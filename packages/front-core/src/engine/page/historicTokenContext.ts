/**
 * Operating on a retired deployment's l2Token, such as a paylink refund. Its co-signer seals to that token's
 * own portal domain, and its token service is pinned to its address.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { portalContract } from "../../oxide/oxideToken"
import type { NodeGenerations } from "./nodeGenerations"
import { l1PublicClient, type PageChainConfig } from "./pageChain"
import {
  detectHistoricDeployments,
  TokenService,
  type ObsidionAccount,
  type ObsidionWallet,
  type RegisteredTeeSigner,
} from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"

/** The nodes the profile names for retired portals' rollups, by lower-case portal. */
type SourceNodes = { sourceRollupNodes?: ReadonlyMap<string, string> }

/** The chain a retired token's co-signer is read from. */
export type TeeSigners = { teeSignerOfToken(token: string): Promise<RegisteredTeeSigner> }

/** The retired deployment whose l2Token is `tokenAddress`, or null when none in the manifest has it. */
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

/**
 * Whether the probe reads `historic`. Another generation's live portal is left to that generation's
 * app until it freezes: this build reads such a source only to refund it.
 */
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

/** Token service + TEE signer for a retired tuple. A dead historic enclave fails loudly here. */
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
