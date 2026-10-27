import {
  featureBridge,
  isAllZeroHex,
  type OxideDeployment,
  type OxideFeature,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address } from "viem"
import { logger } from "src/utils/logger"

/** The Etherplan project of oxide's bridge swaps. */
export const SWAP_PROJECT = "swap"

/** The Uniswap V3 fee tier a swap routes through when the feature names none: 0.05%. */
export const DEFAULT_SWAP_POOL_FEE = 500

/** One bridge a swap can leave or land in. */
export interface SwapAsset {
  /** The role the swap feature binds the bridge in, such as `dai` or `weth`. */
  role: string
  tuple: OxideEnvTuple
  token: Address
  portal: Address
  /** The bridge's `MultiStepExecutor`: a swap out of this bridge burns into it. */
  executor: Address
}

/** Swaps between the bridges of one deployment. */
export interface BridgeSwaps {
  featureId: string
  assets: readonly SwapAsset[]
  adapters: { uniswapV3: Address; portalDeposit: Address }
  /** A Uniswap V3 QuoterV2: it prices a route before the burn. */
  quoter: Address
  poolFee: number
}

const isUsableAddress = (value: string | undefined): value is Address =>
  !!value && /^0x[0-9a-fA-F]{40}$/.test(value) && !isAllZeroHex(value)

/** The contract key of the `MultiStepExecutor` that serves the bridge in `role`. */
export const swapExecutorKey = (role: string) => `multiStepExecutor.${role}`

export function swapFeature(deployment: OxideDeployment): OxideFeature | undefined {
  return deployment.features?.find((feature) => feature.project === SWAP_PROJECT)
}

/**
 * The swaps the deployment's swap feature lists. A role whose bridge or executor is missing is left out. Undefined,
 * with the reason logged, where fewer than two bridges remain or an adapter or the quoter is unusable.
 */
export function resolveBridgeSwaps(deployment: OxideDeployment): BridgeSwaps | undefined {
  const feature = swapFeature(deployment)
  if (!feature) return undefined
  const unusable = (what: string) => {
    logger.warn(
      `[swaps] swap feature ${feature.id} of deployment ${deployment.label} has no usable ${what}; no swaps there`,
    )
    return undefined
  }
  const assets = Object.keys(feature.bridges).flatMap((role): SwapAsset[] => {
    const bridge = featureBridge(deployment, feature, role)
    const executor = feature.contracts[swapExecutorKey(role)]
    if (!bridge || !isUsableAddress(executor)) {
      logger.warn(`[swaps] swap feature ${feature.id} leaves out ${role}: no bridge or executor`)
      return []
    }
    return [
      {
        role,
        tuple: bridge.tuple,
        token: bridge.underlying as Address,
        portal: bridge.portal as Address,
        executor,
      },
    ]
  })
  const { uniswapV3Adapter, portalDepositAdapter, uniswapV3Quoter } = feature.contracts
  if (assets.length < 2) return unusable("pair of bridges")
  if (!isUsableAddress(uniswapV3Adapter)) return unusable("uniswapV3Adapter")
  if (!isUsableAddress(portalDepositAdapter)) return unusable("portalDepositAdapter")
  if (!isUsableAddress(uniswapV3Quoter)) return unusable("uniswapV3Quoter")
  const poolFee = feature.variables.poolFee
  return {
    featureId: feature.id,
    assets,
    adapters: { uniswapV3: uniswapV3Adapter, portalDeposit: portalDepositAdapter },
    quoter: uniswapV3Quoter,
    poolFee: typeof poolFee === "number" ? poolFee : DEFAULT_SWAP_POOL_FEE,
  }
}

export function swapAsset(swaps: BridgeSwaps, role: string): SwapAsset {
  const asset = swaps.assets.find((candidate) => candidate.role === role)
  if (!asset) throw new Error(`Swaps on this network do not include ${role}`)
  return asset
}
