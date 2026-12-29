import { spotUsd, type AssetPrice } from "@obsidion/front-core/headless"
import { usdCharge } from "../../format"

/**
 * `$0.10`: what `units` of a token with `decimals` are worth at `price`. Absent while the price
 * is unread.
 */
export const unitsUsd = (
  units: bigint,
  decimals: number,
  price: Pick<AssetPrice, "usd"> | undefined,
): string | undefined => (price ? usdCharge(spotUsd(units, decimals, price)) : undefined)
