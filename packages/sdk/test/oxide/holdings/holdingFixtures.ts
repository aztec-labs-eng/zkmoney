import type {
  ExecutorHolding,
  MultiStepExecutor,
  OxideBridge,
  SpotHolding,
  SpotTerms,
} from "@obsidion/core/oxide"
import { getAddress } from "viem"
import type { Address } from "viem"
import type { HoldingDeployment } from "../../../src/oxide/holdings/holdingDeployment.js"

const address = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "0")}`)

export const DAI = address(0xda1)
export const USDS = address(0x05d5)
/** Six decimals. */
export const USDC = address(0x05dc)
export const VAULT = address(0x7a01)
export const WETH = address(0x3e7)
export const ETH_USD_FEED = address(0xfeed)
export const EXECUTOR = address(0xe1)
export const ERC4626_ADAPTER = address(0xad1)
export const PORTAL_DEPOSIT_ADAPTER = address(0xad2)
export const SKY_CONVERTER_ADAPTER = address(0xad3)
export const MAKER_PSM_ADAPTER = address(0xad4)
export const UNISWAP_V3_ADAPTER = address(0xad5)
/** Wraps and unwraps `WETH`. */
export const WETH_ADAPTER = address(0xad6)
export const OPERATION_EXECUTOR = address(0xe2)
export const MAIN_PORTAL = address(0x9001)
export const HELD_PORTAL = address(0x9002)

export const MULTI_STEP: MultiStepExecutor = {
  id: "fea-multistep-v6",
  address: EXECUTOR,
  adapters: {
    erc4626: ERC4626_ADAPTER,
    portalDeposit: PORTAL_DEPOSIT_ADAPTER,
    skyConverter: SKY_CONVERTER_ADAPTER,
    makerPsm: MAKER_PSM_ADAPTER,
    uniswapV3: UNISWAP_V3_ADAPTER,
    weth: WETH_ADAPTER,
  },
  operationExecutor: OPERATION_EXECUTOR,
}

const bridge = (underlying: Address, portal: Address) =>
  ({ underlying, token: underlying, portal, l2Token: "0x01" } as unknown as OxideBridge)

/** A vault of `conversion`'s asset, as the core catalog reads it, its addresses in lower case. */
export const vaultHolding = (conversion: ExecutorHolding["conversion"]): ExecutorHolding => ({
  id: "fea-vault-test-v6",
  kind: "yield",
  l2Token: "0x01",
  base: bridge(DAI.toLowerCase() as Address, MAIN_PORTAL),
  held: bridge(VAULT.toLowerCase() as Address, HELD_PORTAL),
  terms: "erc4626",
  conversion,
  rail: "executor",
  executor: MULTI_STEP,
})

/** A spot holding on the executor, as the core catalog reads it, its addresses in lower case. */
export const spotHolding = (
  conversion: SpotHolding["conversion"],
  token: Address,
  spot: SpotTerms,
): SpotHolding => ({
  id: "fea-spot-test",
  kind: "spot",
  l2Token: "0x02",
  base: bridge(DAI.toLowerCase() as Address, MAIN_PORTAL),
  held: bridge(token.toLowerCase() as Address, HELD_PORTAL),
  terms: "none",
  spot,
  conversion,
  rail: "executor",
  executor: MULTI_STEP,
})

const base = {
  chainId: 1n,
  executor: EXECUTOR,
  operationExecutor: OPERATION_EXECUTOR,
  portalDepositAdapter: PORTAL_DEPOSIT_ADAPTER,
  base: { portal: MAIN_PORTAL, token: DAI },
}

/** A sandbox stand-in asset's terms: a mock feed, and no swap path. */
export const SANDBOX_SPOT: SpotTerms = {
  price: { kind: "chainlink", feed: ETH_USD_FEED.toLowerCase() },
  path: [],
  maxSlippageBps: 200,
}

const held = (asset: Address) => ({ portal: HELD_PORTAL, token: VAULT, asset })

/** A vault of DAI, with no conversion. */
export const DAI_VAULT: HoldingDeployment = { ...base, held: held(DAI) }

/** A vault of USDS, reached through Sky's converter. */
export const USDS_VAULT: HoldingDeployment = { ...base, held: held(USDS) }

/** A vault of USDC, reached through the PSM. */
export const USDC_VAULT: HoldingDeployment = { ...base, held: held(USDC) }

/** A chain that answers the reads a vault's route binds with: its vault's asset and the converter's tokens. */
export const fakeChain = (asset: Address = USDS, converter = { dai: DAI, usds: USDS }) => ({
  getChainId: async () => 1,
  simulateBlocks: async () => {
    throw new Error("unexpected simulateBlocks")
  },
  getBlock: async () => {
    throw new Error("unexpected getBlock")
  },
  readContract: async (read: { address: Address; functionName: string }) => {
    const answers: Record<string, unknown> = {
      [`${VAULT}.asset`]: asset,
      [`${SKY_CONVERTER_ADAPTER}.DAI`]: converter.dai,
      [`${SKY_CONVERTER_ADAPTER}.USDS`]: converter.usds,
      [`${WETH_ADAPTER}.WETH`]: WETH,
    }
    const answer = answers[`${read.address}.${read.functionName}`]
    if (answer === undefined) throw new Error(`unexpected ${read.functionName} on ${read.address}`)
    return answer
  },
})
