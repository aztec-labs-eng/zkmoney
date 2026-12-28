/**
 * The step that turns a route's DAI into USDC or USDT on the `MultiStepExecutor`: Maker's PSM for
 * USDC, Curve's 3pool for USDT. A bridge-out and a payout both start with it.
 */
import { MakerPsmAdapterAbi, CurveAdapterAbi } from "@obsidion/l1-contracts/artifacts.js"
import { MAINNET_USDC, MAINNET_USDT } from "@obsidion/l1-contracts/deposit_tokens.js"
import { adapters, type Step } from "@obsidion/l1-contracts/multi_step/index.js"
import { decodeFunctionData, getAddress, isAddressEqual, type Address, type Hex } from "viem"
import { PSM_MAINNET } from "../holdings/conversions/psm.js"
import { executorAdapter } from "../holdings/holdingDeployment.js"
import type { ExecutorRouteDeployment } from "./executorUnwrap.js"

/** The stablecoins a route converts DAI into. */
export type ExecutorStablecoin = "USDC" | "USDT"

/** Their contracts on Ethereum. */
export const STABLECOIN_TOKENS = {
  USDC: MAINNET_USDC.toString() as Address,
  USDT: MAINNET_USDT.toString() as Address,
} as const satisfies Record<ExecutorStablecoin, Address>

/** Curve's DAI–USDC–USDT pool. */
const THREE_POOL_MAINNET: Address = "0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7"

/** The pool's coins, by their index there. */
const poolCoins = (dai: Address) => [dai, STABLECOIN_TOKENS.USDC, STABLECOIN_TOKENS.USDT]

/** The step that sells `deployment`'s DAI for USDC through Maker's PSM. */
export function psmConversion(deployment: ExecutorRouteDeployment, minOut: bigint): Step {
  const { makerPsm } = adapters({
    chainId: 1n,
    configs: { makerPsm: { address: executorAdapter(deployment.executor, "makerPsm") } },
  })
  return makerPsm.buyGem({
    psm: {
      address: getAddress(PSM_MAINNET.litePsm),
      stable: deployment.token,
      gem: STABLECOIN_TOKENS.USDC,
    },
    minOut,
  })
}

/** The step that sells `deployment`'s DAI for `to` through Curve's 3pool. */
export function curveConversion(
  deployment: ExecutorRouteDeployment,
  to: ExecutorStablecoin,
  minOut: bigint,
): Step {
  const { executor, token: dai } = deployment
  const { curve } = adapters({
    chainId: 1n,
    configs: { curve: { address: executorAdapter(executor, "curve") } },
  })
  return curve.exchange({
    pool: { address: THREE_POOL_MAINNET, coins: poolCoins(dai) },
    from: dai,
    to: STABLECOIN_TOKENS[to],
    minOut,
  })
}

/** The step that sells `deployment`'s DAI for at least `minOut` of `to`. */
export function stableConversion(
  deployment: ExecutorRouteDeployment,
  to: ExecutorStablecoin,
  minOut: bigint,
): Step {
  return to === "USDC" ? psmConversion(deployment, minOut) : curveConversion(deployment, to, minOut)
}

/** What a conversion's call names. */
export interface StableConversion {
  to: ExecutorStablecoin
  /** The least it returns, in 6-decimal units. */
  minOut: bigint
  recipient: Address
}

/** The conversion a call runs. Any other call, or another pool's, reads as none. */
export function decodeStableConversion(data: Hex): StableConversion | undefined {
  try {
    const call = decodeFunctionData({ abi: [...MakerPsmAdapterAbi, ...CurveAdapterAbi], data })
    if (call.functionName === "psmBuyGem") {
      const [psm, , minOut, recipient] = call.args
      if (!isAddressEqual(psm, getAddress(PSM_MAINNET.litePsm))) return undefined
      return { to: "USDC", minOut, recipient: getAddress(recipient) }
    }
    if (call.functionName === "curveExchange") {
      const [pool, from, to, , minOut, recipient] = call.args
      const token = to === 1n ? "USDC" : to === 2n ? "USDT" : undefined
      if (!isAddressEqual(pool, THREE_POOL_MAINNET) || from !== 0n || !token) return undefined
      return { to: token, minOut, recipient: getAddress(recipient) }
    }
  } catch {
    // Neither conversion.
  }
  return undefined
}
