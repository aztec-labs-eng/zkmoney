// A listed spot holding the session shows, for a screen that moves funds into or out of it.
import { memoryStore } from "@obsidion/front-core"
import type {
  HoldingsRegistry,
  HoldingValue,
  SpotHolding,
  YieldHolding,
} from "@obsidion/front-core/holdings"
import type { SessionValues } from "./session"

const ONE = 10n ** 18n
export const WETH = "fea-multistep-weth"
export const WETH_RISK = "weth-risk-text"

/** Session values holding none of WETH, priced at $2,000; `movesService` serves its moves. */
export function spotHoldingSession(movesService: unknown): SessionValues {
  const ether: HoldingValue = {
    featureId: WETH,
    kind: "spot",
    name: "Ether",
    exitOnly: false,
    shares: 0n,
    usd: 0n,
    symbol: "ETH",
    figure: {
      sharePrice: ONE,
      shareDecimals: 18,
      asset: { symbol: "WETH", decimals: 18 },
      usdPerAsset: 2000n * ONE,
      native: true,
      readAt: 1,
    },
  }
  const registry = {
    holdings: [{ featureId: WETH, held: { portal: "0x01" }, display: { riskText: WETH_RISK } }],
    errors: [],
  } as unknown as HoldingsRegistry<SpotHolding>
  return {
    holdings: {
      yield: memoryStore<HoldingsRegistry<YieldHolding> | undefined>(undefined).readonly,
      spot: memoryStore<HoldingsRegistry<SpotHolding> | undefined>(registry).readonly,
    },
    spotValues: memoryStore([ether]).readonly,
    movesService,
  }
}
