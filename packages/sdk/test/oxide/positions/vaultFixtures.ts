import type { MultiStepFeature, PositionFeature } from "@obsidion/core/oxide"
import { getAddress, type Address, type PublicClient } from "viem"
import { curveConversion } from "../../../src/oxide/positions/conversions/curve.js"
import { daiUsdsConversion } from "../../../src/oxide/positions/conversions/daiUsds.js"
import { noConversion } from "../../../src/oxide/positions/conversions/none.js"
import {
  LITE_PSM,
  UNISWAP_V3_QUOTER,
  psmConversion,
} from "../../../src/oxide/positions/conversions/psm.js"
import type { BoundConversion } from "../../../src/oxide/positions/vaultConversion.js"
import type { VaultRouteDeployment } from "../../../src/oxide/positions/vaultDeployment.js"

const address = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "0")}`)

export const DAI = address(0xda1)
export const USDS = address(0x05d5)
/** Six decimals. */
export const USDC = address(0x05dc)
/** Six decimals. */
export const POOL_COIN = address(0x05d7)
export const CURVE_POOL = address(0xc3)
export const VAULT = address(0x7a01)
export const EXECUTOR = address(0xe1)
export const ERC4626_ADAPTER = address(0xad1)
export const PORTAL_DEPOSIT_ADAPTER = address(0xad2)
export const SKY_CONVERTER_ADAPTER = address(0xad3)
export const MAKER_PSM_ADAPTER = address(0xad4)
export const UNISWAP_V3_ADAPTER = address(0xad5)
export const CURVE_ADAPTER = address(0xad6)
export const MAIN_PORTAL = address(0x9001)
export const POSITION_PORTAL = address(0x9002)

export const FEATURE: MultiStepFeature = {
  id: "fea-multistep-v6",
  multiStepExecutor: EXECUTOR,
  adapters: {
    erc4626: ERC4626_ADAPTER,
    portalDeposit: PORTAL_DEPOSIT_ADAPTER,
    skyConverter: SKY_CONVERTER_ADAPTER,
    makerPsm: MAKER_PSM_ADAPTER,
    uniswapV3: UNISWAP_V3_ADAPTER,
    curve: CURVE_ADAPTER,
  },
}

const bridge = (underlying: Address, portal: Address) => ({
  underlying,
  token: underlying,
  portal,
  l2Token: `0x${"a1".repeat(32)}`,
  tuple: {} as PositionFeature["main"]["tuple"],
})

/** A vault position from Main's DAI, as core reads its feature. */
export const POSITION: PositionFeature = {
  id: "fea-vault-test-v6",
  kind: "vault",
  conversion: "None",
  main: bridge(DAI, MAIN_PORTAL),
  position: bridge(VAULT, POSITION_PORTAL),
}

/** A chain whose Sky converter swaps `dai` and USDS. */
export const converterChain = (dai: Address = DAI) =>
  ({
    readContract: async ({ address, functionName }: { address: Address; functionName: string }) => {
      if (address === SKY_CONVERTER_ADAPTER && functionName === "DAI") return dai
      if (address === SKY_CONVERTER_ADAPTER && functionName === "USDS") return USDS
      throw new Error(`unexpected read ${functionName} on ${address}`)
    },
  } as unknown as PublicClient)

/** USDC to 18 decimals. */
export const USDC_SCALE = 10n ** 12n

/**
 * The LitePSM at `tout` (18 decimals), and a quoter that pays `exitRateBps` of par for USDC in DAI.
 * Any other read goes to `other`.
 */
export function psmChain(
  { tout = 0n, exitRateBps = 9_999n } = {},
  other?: (read: { address: Address; functionName: string; args?: readonly unknown[] }) => unknown,
) {
  const psm: Record<string, unknown> = {
    dai: DAI,
    gem: USDC,
    to18ConversionFactor: USDC_SCALE,
    tout,
  }
  return {
    readContract: async (read: {
      address: Address
      functionName: string
      args?: readonly unknown[]
    }) => {
      if (read.address === LITE_PSM && read.functionName in psm) return psm[read.functionName]
      if (read.address === UNISWAP_V3_QUOTER && read.functionName === "quoteExactInputSingle") {
        const [{ amountIn }] = read.args as [{ amountIn: bigint }]
        return [(amountIn * USDC_SCALE * exitRateBps) / 10_000n, 0n, 0, 0n]
      }
      if (other) return other(read)
      throw new Error(`unexpected read ${read.functionName} on ${read.address}`)
    },
  } as unknown as PublicClient
}

/** {@link POOL_COIN} to 18 decimals. */
export const POOL_COIN_SCALE = 10n ** 12n

/**
 * A 3pool of DAI, USDC and {@link POOL_COIN} that pays `rateBps` of par, and a vault of `asset`.
 * Any other read goes to `other`.
 */
export function curveChain(
  { rateBps = 9_990n, asset = POOL_COIN } = {},
  other?: (read: { address: Address; functionName: string; args?: readonly unknown[] }) => unknown,
) {
  const coins = [DAI, USDC, POOL_COIN]
  const decimals: Record<Address, number> = { [DAI]: 18, [USDC]: 6, [POOL_COIN]: 6 }
  return {
    readContract: async (read: {
      address: Address
      functionName: string
      args?: readonly unknown[]
    }) => {
      const [first, second, third] = (read.args ?? []) as bigint[]
      if (read.address === CURVE_POOL && read.functionName === "coins") {
        const coin = coins[Number(first)]
        if (!coin) throw new Error("execution reverted")
        return coin
      }
      if (read.address === CURVE_POOL && read.functionName === "get_dy") {
        const [from, to] = [decimals[coins[Number(first)]!]!, decimals[coins[Number(second)]!]!]
        return (third! * 10n ** BigInt(to) * rateBps) / (10n ** BigInt(from) * 10_000n)
      }
      if (read.address === VAULT && read.functionName === "asset") return asset
      if (read.functionName === "decimals" && read.address in decimals) {
        return decimals[read.address]
      }
      if (other) return other(read)
      throw new Error(`unexpected read ${read.functionName} on ${read.address}`)
    },
  } as unknown as PublicClient
}

/** {@link POSITION} converting through the 3pool. */
export const CURVE_POSITION: PositionFeature = {
  ...POSITION,
  conversion: "Curve",
  curvePool: CURVE_POOL,
}

export const NONE = await noConversion.bind(converterChain(), FEATURE, 1n, POSITION)
export const DAI_USDS = await daiUsdsConversion.bind(converterChain(), FEATURE, 1n, POSITION)
export const PSM = await psmConversion.bind(psmChain(), FEATURE, 1n, POSITION)
export const CURVE = await curveConversion.bind(curveChain(), FEATURE, 1n, CURVE_POSITION)

/** {@link PSM} moving in, then three more rounds of selling and buying back: past the chunk cap. */
export const TOO_LONG: BoundConversion = {
  steps: (direction, minOut) =>
    direction === "in"
      ? [
          ...PSM.steps("in", minOut),
          ...Array.from({ length: 3 }, () => [
            ...PSM.steps("out", minOut),
            ...PSM.steps("in", minOut),
          ]).flat(),
        ]
      : [],
  quote: PSM.quote,
}

const base = {
  chainId: 1n,
  executor: EXECUTOR,
  erc4626Adapter: ERC4626_ADAPTER,
  portalDepositAdapter: PORTAL_DEPOSIT_ADAPTER,
  main: { portal: MAIN_PORTAL, token: DAI },
  position: { portal: POSITION_PORTAL },
}

/** A vault of DAI, with no conversion. */
export const DAI_VAULT: VaultRouteDeployment = { ...base, vault: { address: VAULT, asset: DAI } }

/** A vault of USDS, with {@link DAI_USDS}. */
export const USDS_VAULT: VaultRouteDeployment = { ...base, vault: { address: VAULT, asset: USDS } }

/** A vault of USDC, with {@link PSM}. */
export const USDC_VAULT: VaultRouteDeployment = { ...base, vault: { address: VAULT, asset: USDC } }

/** A vault of {@link POOL_COIN}, with {@link CURVE}. */
export const POOL_COIN_VAULT: VaultRouteDeployment = {
  ...base,
  vault: { address: VAULT, asset: POOL_COIN },
}
