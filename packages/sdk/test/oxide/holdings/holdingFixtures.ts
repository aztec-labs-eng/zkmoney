import type { MultiStepFeature, SpotFeature } from "@obsidion/core/oxide"
import { getAddress } from "viem"
import type { Address, Hex, PublicClient } from "viem"
import { daiUsdsConversion } from "../../../src/oxide/holdings/conversions/daiUsds.js"
import { noConversion } from "../../../src/oxide/holdings/conversions/none.js"
import {
  LITE_PSM,
  UNISWAP_V3_QUOTER,
  psmConversion,
} from "../../../src/oxide/holdings/conversions/psm.js"
import type { BoundConversion } from "../../../src/oxide/holdings/conversion.js"
import type {
  HoldingDeployment,
  HoldingRoute,
} from "../../../src/oxide/holdings/holdingDeployment.js"
import { spotTerms } from "../../../src/oxide/holdings/terms.js"
import { erc4626BoundTerms } from "../../../src/oxide/holdings/terms/erc4626.js"

const address = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "0")}`)

export const DAI = address(0xda1)
export const USDS = address(0x05d5)
/** Six decimals. */
export const USDC = address(0x05dc)
export const VAULT = address(0x7a01)
export const WETH = address(0xe7e)
export const ETH_USD_FEED = address(0xfeed)
export const EXECUTOR = address(0xe1)
export const ERC4626_ADAPTER = address(0xad1)
export const PORTAL_DEPOSIT_ADAPTER = address(0xad2)
export const SKY_CONVERTER_ADAPTER = address(0xad3)
export const MAKER_PSM_ADAPTER = address(0xad4)
export const UNISWAP_V3_ADAPTER = address(0xad5)
export const MAIN_PORTAL = address(0x9001)
export const HELD_PORTAL = address(0x9002)

export const FEATURE: MultiStepFeature = {
  id: "fea-multistep-v6",
  multiStepExecutor: EXECUTOR,
  adapters: {
    erc4626: ERC4626_ADAPTER,
    portalDeposit: PORTAL_DEPOSIT_ADAPTER,
    skyConverter: SKY_CONVERTER_ADAPTER,
    makerPsm: MAKER_PSM_ADAPTER,
    uniswapV3: UNISWAP_V3_ADAPTER,
  },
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

export const NONE = await noConversion.bind(converterChain(), FEATURE, 1n)
export const DAI_USDS = await daiUsdsConversion.bind(converterChain(), FEATURE, 1n)
export const PSM = await psmConversion.bind(psmChain(), FEATURE, 1n)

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
  kind: "yield" as const,
  executor: EXECUTOR,
  portalDepositAdapter: PORTAL_DEPOSIT_ADAPTER,
  base: { portal: MAIN_PORTAL, token: DAI },
}

const held = (token: Address, asset: Address) => ({ portal: HELD_PORTAL, token, asset })

/** A vault of DAI, with no conversion. */
export const DAI_VAULT: HoldingDeployment = { ...base, held: held(VAULT, DAI) }

/** A vault of USDS, with {@link DAI_USDS}. */
export const USDS_VAULT: HoldingDeployment = { ...base, held: held(VAULT, USDS) }

/** A WETH spot holding: no terms step. */
export const WETH_TOKEN: HoldingDeployment = { ...base, kind: "spot", held: held(WETH, WETH) }

const NO_READS = {
  readContract: async () => {
    throw new Error("this route reads nothing")
  },
}

/** `deployment` with `conversion`, and its terms read through `client`. */
export const routeOf = (
  deployment: HoldingDeployment,
  conversion: BoundConversion,
  client: Pick<PublicClient, "readContract"> = NO_READS,
): HoldingRoute => {
  const { chainId, held: token } = deployment
  const terms =
    deployment.kind === "yield"
      ? erc4626BoundTerms(client, chainId, ERC4626_ADAPTER, {
          share: token.token,
          asset: token.asset,
        })
      : spotTerms(token.token)
  return { deployment, conversion, terms }
}

/** The WETH holding's feature, priced by {@link ETH_USD_FEED}. */
export const ETH_HOLDING: SpotFeature = {
  id: "fea-token-eth",
  kind: "spot",
  conversion: "UniswapV3",
  base: { underlying: DAI, portal: MAIN_PORTAL } as SpotFeature["base"],
  held: { underlying: WETH, portal: HELD_PORTAL } as SpotFeature["held"],
  feed: ETH_USD_FEED,
  pair: { path: "500" },
}

/** ETH at $3,000 on an 8-decimal feed. */
export const ETH_USD = 3_000n * 10n ** 8n

/**
 * {@link psmChain} with an ETH/USD feed at `ethUsd`, and a quoter whose USDC–WETH swaps pay
 * `poolRateBps` of the feed's price.
 */
export function uniswapChain({ ethUsd = ETH_USD, poolRateBps = 9_990n, decimals = 18 } = {}) {
  const unit = 10n ** BigInt(decimals)
  const usdPerEth = ethUsd * 10n ** 10n
  const isFeed = (address: Address) => address.toLowerCase() === ETH_USD_FEED.toLowerCase()
  const chain = psmChain({}, (read) => {
    if (isFeed(read.address) && read.functionName === "decimals") return 8
    if (read.address === WETH && read.functionName === "decimals") return decimals
    if (isFeed(read.address) && read.functionName === "latestRoundData") {
      return [1n, ethUsd, 0n, 1_000n, 1n]
    }
    if (read.address === UNISWAP_V3_QUOTER && read.functionName === "quoteExactInput") {
      const [path, amountIn] = read.args as [Hex, bigint]
      const fromUsdc = path.slice(0, 42).toLowerCase() === USDC.toLowerCase()
      const atFeed = fromUsdc
        ? (amountIn * USDC_SCALE * unit) / usdPerEth
        : (amountIn * usdPerEth) / unit
      return [(atFeed * poolRateBps) / 10_000n, [], [], 0n]
    }
    throw new Error(`unexpected read ${read.functionName} on ${read.address}`)
  })
  return Object.assign(chain, { getBlock: async () => ({ timestamp: 1_000n }) })
}

/** A vault of USDC, with {@link PSM}. */
export const USDC_VAULT: HoldingDeployment = { ...base, held: held(VAULT, USDC) }
