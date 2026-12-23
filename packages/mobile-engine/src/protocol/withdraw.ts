/** Sending the account's funds to an Ethereum address: a withdrawal, on Ethereum or another chain. */

/** An Ethereum address, as the person typed or pasted it, and the chain the funds land on. */
export interface WithdrawTo {
  address: string
  /** A chain from `withdrawNetworks`, which Across carries the funds to. Absent, Ethereum. */
  chainId?: number
}

/** A chain beside Ethereum that a withdrawal can land on, and the coins that can land there. */
export interface WithdrawNetwork {
  chainId: number
  name: string
  /** USDC first where Across delivers it there, which is the default, then USDT. */
  coins: WithdrawNetworkCoin[]
}

/** A coin that lands on another chain, and the name it goes by there, such as USDT0. */
export interface WithdrawNetworkCoin {
  symbol: WithdrawCoin
  /** The symbol where the chain gives the coin no other name. */
  label: string
}

/** What `quoteWithdrawal` prices: on another chain, `coin` is one of the network's coins. */
export type WithdrawQuoteAsk = WithdrawTo & {
  /** Decimal text in whole tokens. Another chain prices nothing without it. */
  amount?: string
  /** The network's default when absent. */
  coin?: WithdrawCoin
  /**
   * On another chain, a fast exit's prover tip in DAI base units as decimal text, which the fee and
   * minimum then count. Ethereum's quote names the fee without it.
   */
  proverTip?: string
}

/**
 * What a withdrawal to Ethereum arrives as: DAI as the account holds it, or USDC or USDT, which the
 * deployment swaps it into on release.
 */
export type WithdrawCoin = "DAI" | "USDC" | "USDT"

/**
 * What a withdrawal to an address costs, and whether the account sent there before. Not `valid`
 * when the address fails its checksum. A withdrawal to another chain is priced for its `amount`.
 */
export type WithdrawQuote =
  | { valid: false }
  | {
      valid: true
      /**
       * What the withdrawal takes out of the amount, in whole base units as decimal text: the
       * relayer's fee, and on another chain the bridge's fees and the swap's slippage too. Another
       * chain's is absent until the amount clears `minimum`. Ethereum's is a DAI withdrawal's:
       * `quoteWithdrawalArrival` names one's that swaps or carries ETH for gas.
       */
      fee?: string
      /** No earlier withdrawal of the account went to the address. */
      firstTime: boolean
      /**
       * On Ethereum, what the address can receive, the default first. DAI alone where the
       * deployment swaps nothing. An ether.fi Cash address gets USDC and USDT alone, the only coins
       * ether.fi credits, so none where the deployment swaps nothing. Absent on another chain.
       */
      coins?: WithdrawCoin[]
      /** The address is an ether.fi Cash account. */
      etherfi?: true
      /**
       * On another chain, the address does not credit deposits there (such as an ether.fi Cash
       * account off its top-up chains).
       */
      unsupported?: true
      /** On another chain, the least that lands there, named as the network names its coin. */
      lands?: { atomic: string; decimals: number; symbol: string }
      /** On another chain, the amount is too small: the least that clears, in base units. */
      minimum?: string
      /**
       * On another chain, the withdrawal's own fee and relayer tip, before the bridge takes its part,
       * in base units as decimal text. Fast is refused unless the amount exceeds it plus the tip.
       */
      ownFee?: string
      /**
       * On Ethereum, the address can take ETH for network fees with the withdrawal: the deployment
       * swaps a gas share, and the address is neither a contract nor an ether.fi Cash account.
       * `hasEth` says the address already holds some. `limit` is the most one withdrawal burns, in DAI
       * base units, the ETH included. Absent when it can't, or a read failed.
       */
      gas?: { hasEth: boolean; limit: string }
      /**
       * On Ethereum, the address holds no ETH and never sent a transaction, whether or not the
       * deployment swaps a gas share. Absent for a contract, or when a read failed.
       */
      unused?: true
    }

/**
 * The faster withdrawal option as the page last quoted it, matching front-core's `shownOffer` and
 * `fasterIsWorthIt`. The page polls while the app subscribes to `fasterOffer`.
 */
export interface WithdrawSpeedOffer {
  /** The first quote is still being worked out, or the last one went stale. */
  loading: boolean
  /** Standard exit's ETA in seconds from now, when known even with no fast offer. */
  standardEtaSeconds?: number
  /** The fast exit offer, when a non-zero tip is offered and the burn won't miss the tip cutoff. */
  faster?: {
    /** Prover tip in DAI base units as decimal text, taken out of the withdrawal amount. */
    proverTip: string
    /** Fast exit's ETA in seconds from now. */
    etaSeconds: number
    /** True when no tip would save enough time: already as fast as it can be, so no tip is paid. */
    settled: boolean
  }
}

/** A withdrawal of `amount` to `address` that arrives as `coin`. */
export interface WithdrawArrivalAsk extends WithdrawTo {
  /** Decimal text in whole tokens, as the pay sheet holds it. */
  amount: string
  coin: WithdrawCoin
  /** Optional prover tip for a fast exit, in DAI base units as decimal text. */
  proverTip?: string
  /** DAI base units as decimal text that land as ETH, on top of `amount`. */
  gas?: string
}

/**
 * What a withdrawal would deliver now, in `coin`'s base units as decimal text, with its decimals.
 * `fee` is all it takes out of the amount, `proverTip` included, in DAI base units as decimal text.
 * Its relayer tip follows Ethereum's gas price. Null when the amount does not cover the fee.
 */
export type WithdrawArrival = { atomic: string; decimals: number; fee?: string } | null

export interface WithdrawRequests {
  /** Says the Withdraw page opened, which the page reports as the web's Withdraw page does. */
  withdrawOpened: { params: null; result: null }
  /** Reads the fee, the coins the address takes, and the account's earlier withdrawals. It sends nothing. */
  quoteWithdrawal: { params: WithdrawQuoteAsk; result: WithdrawQuote }
  /** Prices what a swapped withdrawal delivers, as the web's withdrawal does. It sends nothing. */
  quoteWithdrawalArrival: { params: WithdrawArrivalAsk; result: WithdrawArrival }
  /** The chains beside Ethereum the account's withdrawals can land on. It sends nothing. */
  withdrawNetworks: { params: null; result: WithdrawNetwork[] }
}
