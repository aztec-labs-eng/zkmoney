import {
  featureBridge,
  isAllZeroHex,
  type OxideDeployment,
  type OxideFeature,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address } from "viem"
import { logger } from "src/utils/logger"
import type { UsdValuation } from "../limits/amountLimits"

/** The Etherplan project of oxide's gold feature. */
export const GOLD_PROJECT = "gold"

/** The role the gold feature binds its bridge in. */
export const GOLD_ROLE = "gold"

/** Gold on one deployment: the bridge of the gold token and the contract that prices it. */
export interface GoldDeployment {
  feature: string
  /** The gold bridge. Its `token` is the gold token, such as XAUt. */
  tuple: OxideEnvTuple
  /** The feature's `GoldUsdPrice`, which prices one whole token in USD. */
  price: Address
}

const isUsableAddress = (value: string | undefined): value is Address =>
  !!value && /^0x[0-9a-fA-F]{40}$/.test(value) && !isAllZeroHex(value)

/** The deployment's gold feature, if it lists one. */
export function goldFeature(deployment: OxideDeployment): OxideFeature | undefined {
  return deployment.features?.find((feature) => feature.project === GOLD_PROJECT)
}

/**
 * Gold on `deployment`. Undefined where the deployment lists no gold feature, or one that binds no bridge of the
 * deployment or lists no usable `goldUsdPrice`: Gold then stays hidden.
 */
export function resolveGold(deployment: OxideDeployment): GoldDeployment | undefined {
  const feature = goldFeature(deployment)
  if (!feature) return undefined
  const bridge = featureBridge(deployment, feature, GOLD_ROLE)
  const price = feature.contracts.goldUsdPrice
  const unusable = (what: string) => {
    logger.warn(
      `[gold] gold feature ${feature.id} of deployment ${deployment.label} has no usable ${what}; no Gold there`,
    )
    return undefined
  }
  if (!bridge) return unusable(`${GOLD_ROLE} bridge`)
  if (!isUsableAddress(price)) return unusable("goldUsdPrice")
  return { feature: feature.id, tuple: bridge.tuple, price }
}

/** Thrown when the feature's price contract prices another Portal than the gold bridge's. */
export class GoldPriceMismatchError extends Error {
  constructor(price: string, portal: string, expected: string) {
    super(`Gold price ${price} prices portal ${portal}, not the gold bridge's portal ${expected}`)
    this.name = "GoldPriceMismatchError"
  }
}

/** Refuse a gold price whose `PORTAL()` is not the gold bridge's Portal, so no balance is valued by another token's. */
export function assertGoldPricePortal(gold: GoldDeployment, pricedPortal: string): void {
  if (pricedPortal.toLowerCase() !== gold.tuple.portal.toLowerCase()) {
    throw new GoldPriceMismatchError(gold.price, pricedPortal, gold.tuple.portal)
  }
}

/** The USD value, 18 decimals, of `amount` base units at `usdPerToken` (18 decimals per whole token). Rounds down. */
export function goldUsdValue(amount: bigint, usdPerToken: bigint, decimals: number): bigint {
  return (amount * usdPerToken) / 10n ** BigInt(decimals)
}

/** Gold at its live price, as the published USD limits value it. */
export function goldUsdValuation(usdPerToken: bigint): UsdValuation {
  return {
    source: "gold-usd-price",
    usdPerToken: { numerator: usdPerToken, denominator: 10n ** 18n },
  }
}
