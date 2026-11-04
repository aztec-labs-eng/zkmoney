import {
  bindVaultConversion,
  buildVaultMove,
  erc4626Reader,
  findVaultMoveDeposit,
  quoteVaultMove,
  readVaultLimits,
  readVaultRouteDeployment,
} from "@obsidion/sdk"
import type { EthUsdSource } from "@obsidion/sdk"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { erc20Abi } from "viem"
import type { Hex, PublicClient } from "viem"
import { findBlockAtTime } from "../../../oxide/deploymentScanRange"
import type { VaultRoutes } from "./types"

export type PositionsL1 = Pick<
  PublicClient,
  | "readContract"
  | "getBlock"
  | "getBlockNumber"
  | "getChainId"
  | "getContractEvents"
  | "estimateMaxPriorityFeePerGas"
  | "simulateBlocks"
>

/** The sdk's vault route module over `l1`; `eth` prices the relayer's tip. */
export function sdkVaultRoutes(l1: PositionsL1, eth: EthUsdSource): VaultRoutes {
  return {
    async read(position, conversions) {
      const chainId = BigInt(await l1.getChainId())
      const { executor: feature } = position
      const featurePosition = { ...position, id: position.featureId }
      const [deployment, conversion] = await Promise.all([
        readVaultRouteDeployment(l1, { chainId, executor: feature, position: featurePosition }),
        bindVaultConversion(conversions, l1, { chainId, feature, position: featurePosition }),
      ])
      return { deployment, conversion }
    },
    quote: (route, direction, amount, options) =>
      quoteVaultMove(l1, route.deployment, route.conversion, {
        direction,
        amount,
        eth,
        ...options,
      }),
    build: (route, args) => buildVaultMove(route.deployment, route.conversion, args),
    findDeposit: (route, args) => findVaultMoveDeposit(l1, route.deployment, args),
    limits: (route) => readVaultLimits(l1, route.deployment),
    assetsOf: (route, shares) =>
      erc4626Reader(l1, route.deployment.vault.address).convertToAssets(shares),
    token: async (address) => {
      const read = <F extends "symbol" | "decimals">(functionName: F) =>
        l1.readContract({ address, abi: erc20Abi, functionName })
      const [symbol, decimals] = await Promise.all([read("symbol"), read("decimals")])
      return { symbol, decimals }
    },
    commitment: async (secret, recipient) =>
      (await computeRecipientCommitment(secret, recipient)).toString() as Hex,
    head: () => l1.getBlockNumber(),
    async blockAt(timeMs) {
      const head = await l1.getBlockNumber()
      return (await findBlockAtTime(l1, Math.floor(timeMs / 1000), head)) ?? head
    },
  }
}
