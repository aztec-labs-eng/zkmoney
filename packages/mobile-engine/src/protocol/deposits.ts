/** A token a deposit address takes on Ethereum. */
export interface DepositToken {
  address: string
  symbol: string
  /** Its full name, such as USD Coin, or its symbol where the wallet has none. */
  name: string
  decimals: number
}

/** A single-use deposit address for the account, with what a deposit of the token costs. */
export interface DepositOffer {
  /** Checksummed. */
  address: string
  /** The sweep fee, and the least and most one deposit moves, as the app shows them. */
  fee: string
  min: string
  max: string
  /** Whole minutes until a deposit sent now is in the wallet. */
  minutes: number
}

/** Where a deposit to one of the account's addresses stands. */
export type DepositStage =
  | "waiting"
  | "arriving"
  | "added"
  | "stuck"
  /** Its recovery is sent, and Ethereum has yet to confirm it. */
  | "recovering"
  | "recovered"

/** A deposit the person can send back out to their own Ethereum wallet, and why. */
export interface DepositExit {
  reason: "unsweepable" | "stuck"
  /** Why it hasn't arrived, and what recovering it does. */
  why: string
}

/** A deposit address's record, as the app shows it. Figures are absent until read. */
export interface EngineDeposit {
  address: string
  stage: DepositStage
  exit?: DepositExit
  sent?: string
  fee?: string
  /** What the wallet gets, or got: the sent figure less the fee. */
  credited?: string
}

export interface DepositRequests {
  /** The tokens a deposit address takes, in picker order. */
  depositTokens: { params: null; result: DepositToken[] }
  /** Hands out an address nobody was shown. Its broadcast lands behind it. */
  depositAddress: { params: { token: string }; result: DepositOffer }
  /**
   * Sends a stuck deposit's funds to the connected wallet `from`, which pays the gas. Settles once
   * Ethereum confirms it.
   */
  recoverDeposit: { params: { address: string; from: string }; result: { hash: string } }
}
