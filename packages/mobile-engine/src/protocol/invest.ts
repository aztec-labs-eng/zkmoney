/** The account's Invest: the investing assets it can hold, such as ETH, with their prices. */
import type { EngineDollars } from "./savings"

/** A chart's span, as front-core's `PRICE_TIMEFRAMES` name them. */
export type InvestTimeframe = "1H" | "1D" | "1W" | "1M" | "1Y"

/** How a price moved over a day, as wallet-features' `dayMove` words it. */
export interface InvestDayMove {
  direction: "up" | "down" | "flat"
  /** The dollars one token moved by, unsigned, as `$75.35`. */
  usd: string
  /** The percent it moved by, unsigned, as `4.18`. */
  percent: string
}

/** One investing asset the profile lists or the account still holds. */
export interface EngineInvestLine {
  id: string
  /** What the wallet calls the token, as `ETH`: the profile's symbol, else the id in capitals. */
  symbol: string
  /** The profile's words for it: absent for an asset the profile no longer lists. */
  words?: {
    name: string
    about: string
    /** Where the dollar price comes from, as `DefiLlama`. */
    priceFrom: string
    risk: string
  }
  /** The profile no longer lists it: the account holds some, and can only withdraw it. */
  delisted?: true
  /** The units held, in the token's base units as decimal text; absent until read. */
  units?: string
  /** The token's decimals, which `units` counts in. */
  decimals: number
  /** `units` as the web shows them, as `0.0523 ETH`; absent until read. */
  unitsText?: string
  /** What the units are worth; absent while unread or unpriced. */
  value?: EngineDollars
  /** One whole token's price, as `$1,729.25`; absent until read. */
  price?: string
  /** Absent until the price and its day's change are both read. */
  move?: InvestDayMove
  /** The price read failed and no earlier price is held. */
  priceFailed?: true
  /**
   * What Deposit opens, as wallet-features' `selectInvestActions` picks it: `sheet` the asset's
   * deposit page, `page` Add money, where an account still claiming its @tag or owing its
   * registration deposits first. Absent while no deposit takes the asset, as a delisted one, and
   * until the deposit tokens are read.
   */
  deposit?: "sheet" | "page"
  /** Withdraw shows: the account holds some. */
  withdraw?: true
  /**
   * The coin Add money lists for the asset on Ethereum, as wallet-features' `selectInvestCoins`
   * picks it. Absent while Add money lists none.
   */
  coin?: { symbol: string; name: string }
}

/** The account's Invest, as the web's Invest page reads it. */
export interface EngineInvest {
  /** Invest has an asset to show and the first balance is read. Until then the app shows it coming. */
  available: boolean
  /** The assets and the units of each are read. */
  complete: boolean
  /** The assets' read failed, with none read before. */
  failed: boolean
  lines: EngineInvestLine[]
}

/** A chart's point, as the web's chart shows it once scrubbed. */
export interface InvestChartPoint {
  /** The price at 8 decimals, as decimal text, which the app plots. */
  usd: string
  /** The price as `$1,729.25`. */
  price: string
  /** When it was priced, as `14 December, 09:00`, or `14 December 2026` on a span of days. */
  when: string
}

/** A chart of an asset's price, oldest point first. */
export type InvestChart =
  | { direction: InvestDayMove["direction"]; points: InvestChartPoint[] }
  | { failed: true }

/** An asset's market figures, as the web's Asset info shows them: `$211.91B`, `122.24M ETH`. */
export interface InvestMarket {
  marketCap: string
  volume24h: string
  fullyDiluted: string
  totalSupply: string
}

/** What one deposit of an investing asset costs, as the web's Invest deposit sheet shows it. */
export interface InvestDepositOffer {
  /** The coin the address takes: ETH where the address wraps it into the asset's token. */
  coin: string
  /** The asset's symbol, which a deposit shows as in Invest. */
  symbol: string
  /** The network fee and the most one deposit may send, as `0.0004 WETH`. */
  fee: string
  max: string
  /** Whole minutes until a deposit sent now shows in Invest. */
  minutes: number
}

/** The Invest deposit address handed out last, and what it took in, in the asset's units. */
export interface InvestDepositView {
  id: string
  /** Checksummed. Absent until handed out, as while too many addresses still publish. */
  address?: string
  /** The address could not be derived. */
  failed?: true
  /** Funds reached the address. */
  funded?: true
  /** What Invest gets, or got, of the funds seen: what they hold less the fee. */
  arriving?: string
  /** What reached Invest, once its sweeps landed. */
  arrived?: string
  /** The funds waiting there are over the most one deposit may send, so none is credited. */
  overLimit?: true
}

/** An Invest withdrawal as ETH, as its sheet holds it. */
export interface InvestWithdrawAsk {
  id: string
  /** An Ethereum address, as the person typed or pasted it. */
  address: string
  /** Decimal text in the asset's whole units, as the person typed it. */
  amount: string
}

/** What a withdrawal costs and pays, in the asset's base units as decimal text: the web's quote. */
export interface InvestWithdrawFigures {
  /** What the balance burns. */
  amount: string
  /** The relayer's tip, taken out of the burn. */
  networkFee: string
  /** The least tip the relayer takes now. */
  relayerFloor: string
  /** The deployment's fee, taken out of the burn. */
  protocolFee: string
  /** What the address gets. */
  receives: string
}

/**
 * Why a withdrawal can't go as typed, as the web's sheet says it: more than the units held, more
 * than one withdrawal takes, fees that leave nothing (`feeText` names them when known), or a price
 * that failed, as it does for an address that can't take ETH.
 */
export type InvestWithdrawProblem =
  | { kind: "overspent" }
  | { kind: "limit" }
  | { kind: "fee"; feeText?: string }
  | { kind: "unquoted" }

/** What the Invest withdraw sheet shows for an ask. */
export interface InvestWithdrawQuote {
  /** The most one withdrawal takes, as the amount field holds it. None until the units are read. */
  max?: string
  /** The most one withdrawal takes, as `10 ETH`. */
  limitText: string
  problem?: InvestWithdrawProblem
  /** The address fails its checksum. */
  addressInvalid?: true
  /** The price, once the address and the amount are complete and nothing stops the withdrawal. */
  figures?: InvestWithdrawFigures
  /**
   * What the balance burns, the fees together and what the address gets, as `0.0004 ETH`. With
   * `figures`.
   */
  amountText?: string
  feeText?: string
  receivesText?: string
}

export interface InvestRequests {
  /** The chart of the asset `id` over `timeframe`. */
  investChart: { params: { id: string; timeframe: InvestTimeframe }; result: InvestChart }
  /** The asset `id`'s market figures; null when they can't be read. */
  investMarket: { params: { id: string }; result: InvestMarket | null }
  /**
   * Hands out the account's deposit address for the asset `id`, which the `investDeposit` Store
   * then holds. Refused while the account owes its registration deposit.
   */
  investDeposit: { params: { id: string }; result: InvestDepositOffer }
  /** Prices an Invest withdrawal as ETH, as the web's withdraw sheet does. It sends nothing. */
  quoteInvestWithdrawal: { params: InvestWithdrawAsk; result: InvestWithdrawQuote }
}
