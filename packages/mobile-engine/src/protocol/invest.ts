/** The account's Invest: the investing assets it can hold, such as ETH, with their prices. */
import type { EngineDollars } from "./savings"

/** A chart's span, as front-core's `PRICE_TIMEFRAMES` name them. */
export type InvestTimeframe = "1H" | "1D" | "1W" | "1M" | "1Y"

/** How a price or a holding moved, as wallet-features' `selectDayMove` and `selectRangeMove` word it. */
export interface InvestMove {
  direction: "up" | "down" | "flat"
  /** The percent it moved by, unsigned, as `4.18`. */
  percent: string
}

/** Dollars, and whether they can no longer change, as wallet-features' `selectFigure` decides. */
export type InvestFigure = EngineDollars & { complete: boolean }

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
  /** The units held, as the web's row shows them, as `0.0523 ETH`; absent while unknown. */
  unitsText?: string
  /** What the units are worth, as wallet-features' `lineFigure` decides; absent while unknown. */
  worth?: InvestFigure
  /** Units are held but their price read failed, so they show as not priced: `lineFigure`'s. */
  unpriced?: true
  /** One whole token's price, as `$1,729.25`; absent until read. */
  price?: string
  /**
   * How the holding moved today, as wallet-features' `selectDayMove` reads it. Absent while it is
   * worth nothing, and until the day's change is read.
   */
  move?: InvestMove
  /** The price read answered without a price for the asset. */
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
  /** The profile lists an asset, or the account holds one. Until then the app shows Invest coming. */
  open: boolean
  /** Invest is open and the first balance is read: until then Accounts and the search leave it out. */
  available: boolean
  /** The assets and the units of each listed one are read: until then one `lines` lacks may show. */
  complete: boolean
  /** The assets' read failed, with none read before. */
  failed: boolean
  /**
   * What the assets are worth together, as front-core's `investTotal` and wallet-features'
   * `selectFigure` read it. Absent until each held asset is read and priced.
   */
  total?: InvestFigure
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

/**
 * A chart of an asset's price, oldest point first, and how the price moved over the chart's span,
 * as wallet-features' `selectRangeMove` reads it. The move is absent until its reads land. On `1D`
 * it needs no chart, so it shows when the chart failed.
 */
export type InvestChart = (
  | { direction: InvestMove["direction"]; points: InvestChartPoint[] }
  | { failed: true }
) & { move?: InvestMove & { range: InvestTimeframe } }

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
  /** Checksummed. */
  address: string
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
  /**
   * Reads the investing assets and their prices again, once the assets' read `failed`. Answers when
   * the assets' read ends, `failed` or not.
   */
  readInvest: { params: null; result: null }
  /** The chart of the asset `id` over `timeframe`. */
  investChart: { params: { id: string; timeframe: InvestTimeframe }; result: InvestChart }
  /** The asset `id`'s market figures; null when they can't be read. */
  investMarket: { params: { id: string }; result: InvestMarket | null }
  /**
   * Hands out the account's deposit address for the asset `id` once the relayer was told of it,
   * which for a new one takes a proof and a transaction. The `investDeposit` Store then holds it.
   * Fails when that does, and asking again tries it again. Refused while the account owes its
   * registration deposit.
   */
  investDeposit: { params: { id: string }; result: InvestDepositOffer }
  /** Prices an Invest withdrawal as ETH, as the web's withdraw sheet does. It sends nothing. */
  quoteInvestWithdrawal: { params: InvestWithdrawAsk; result: InvestWithdrawQuote }
}
