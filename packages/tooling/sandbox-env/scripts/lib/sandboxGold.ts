/**
 * Gold as a bridge of the sandbox deployment: a mock Tether Gold (6 decimals, mintable by anyone), a fixed XAU/USD feed,
 * a gold Portal from the deployment's own PortalFactory, and the gold feature's GoldUsdPrice over them.
 */
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  MintableTokenAbi,
  MintableTokenBytecode,
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
} from "@oxide/l1-contracts"
import { GoldUsdPriceAbi, GoldUsdPriceBytecode } from "@oxide/l1-contracts/abis/GoldUsdPrice.js"
import type { Address } from "viem"

export const GOLD_DECIMALS = 6
const ONE_OUNCE = 10n ** BigInt(GOLD_DECIMALS)
/** The mock feed's XAU/USD answer, at Chainlink's 8 decimals. */
export const SANDBOX_XAU_USD = 4_000_00000000n
/** Four days, as the gold feature's default `goldMaxPriceAge`. The mock feed is always fresh. */
const MAX_PRICE_AGE = 4n * 86_400n

/** Gold's Portal caps, in ounce base units: 2 oz a deposit and a 100 oz bucket that refills 1 oz a minute. */
export const GOLD_CAPS = {
  txAmountCap: 2n * ONE_OUNCE,
  rate: ONE_OUNCE / 60n,
  globalLimit: 100n * ONE_OUNCE,
}
/** About $0.10 at the mock price: the gold row's sweep tip and the gold executor's fee. */
export const GOLD_FEE = 25n

export interface GoldBridge {
  xaut: Address
  priceFeed: Address
  portal: Address
  l2Token: string
  deployedAtBlock: string
  goldUsdPrice: Address
}

export async function deployGoldBridge(params: {
  client: ExtendedViemWalletClient
  /** Publishes the L2 token and deploys the Portal of `underlying` with `caps` from the deployment's factory. */
  deployPortal: (
    underlying: Address,
    caps: typeof GOLD_CAPS,
  ) => Promise<{ portal: EthAddress; l2Token: string }>
}): Promise<GoldBridge> {
  const { client } = params
  console.log("Deploying the gold L1 contracts...")
  const deployedAtBlock = String(await client.getBlockNumber())
  const xaut = (
    await deployL1Contract(client, MintableTokenAbi, MintableTokenBytecode, [
      "Tether Gold",
      "XAUt",
      GOLD_DECIMALS,
    ])
  ).address.toString() as Address
  const priceFeed = (
    await deployL1Contract(client, MockV3AggregatorAbi, MockV3AggregatorBytecode, [
      8,
      SANDBOX_XAU_USD,
    ])
  ).address.toString() as Address

  console.log("Publishing zk-XAUt and deploying its portal...")
  const { portal, l2Token } = await params.deployPortal(xaut, GOLD_CAPS)
  const portalAddress = portal.toString() as Address
  const goldUsdPrice = (
    await deployL1Contract(client, GoldUsdPriceAbi, GoldUsdPriceBytecode, [
      portalAddress,
      priceFeed,
      MAX_PRICE_AGE,
    ])
  ).address.toString() as Address
  return { xaut, priceFeed, portal: portalAddress, l2Token, deployedAtBlock, goldUsdPrice }
}
