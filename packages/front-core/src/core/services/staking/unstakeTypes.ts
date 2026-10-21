import type { Address, Hex } from "viem"

/** One part of an unstake that waits in the exit queue, priced today. Base units. */
export interface UnstakeTrancheQuote {
  shares: bigint
  /** AZTEC the shares redeem for today. */
  assets: bigint
  /** What that AZTEC sells for today at the price oracle. The finish sells at that day's price. */
  daiToday: bigint
}

/** What an unstake does and costs, priced on L1 before the user confirms. Base units throughout. */
export interface UnstakeQuote {
  shares: bigint
  /** AZTEC all the shares redeem for today. */
  assets: bigint
  /** Shares sold now, from the vault's free AZTEC. Zero when nothing is free. */
  nowShares: bigint
  nowAssets: bigint
  /** DAI the now part adds to the balance at today's price, after the tip and the bridge's cut. */
  nowDai: bigint
  /** The least DAI the now part's escrow accepts, before the bridge's cut; below it nothing happens. */
  minNowDai: bigint
  /** Parts that wait in the exit queue and finish on their own once the vault frees AZTEC. */
  tranches: UnstakeTrancheQuote[]
  laterDaiToday: bigint
  /** The most each part's finish may tip; it pays its cost plus margin at the finish, up to this. */
  finishMaxTip: bigint
  /** DAI the relayer gets for the transaction that runs now. */
  legTip: bigint
  /** Set when nothing is free: a burn of private DAI pays for joining the queue. */
  paid?: { amount: bigint; sourceCut: bigint; releaseTip: bigint }
  /** DAI this unstake costs now: the tip, plus the paid call's burn fees, plus the bridge's cut on the now part. */
  fee: bigint
  /** Free AZTEC the vault had when priced. */
  free: bigint
}

/** `StakeEscrow.Args` as stored: bigints as decimal strings. */
export interface StoredEscrowArgs {
  route: number
  receiver: Address
  recipientCommitment: Hex
  minOut: string
  recoveryCommitment: Hex
  relayerTip: string
  nonce: Hex
}

export interface UnstakeDeposit {
  inboxIndex: string
  amount: string
  claimed: boolean
  txHash?: Hex
  blockNumber?: string
}

/** One escrow of an unstake: the part sold now, a queued part's finish, or the paid call that queued them. */
export interface UnstakeLeg {
  kind: "now" | "finish" | "paid"
  escrow: Address
  args: StoredEscrowArgs
  shares: string
  /** AZTEC the shares redeemed for when priced. Absent on a rescanned leg. */
  assets?: string
  /** DAI the leg was priced at: the now part's sale, or a queued part's value today. */
  quotedDai: string
  /** DAI the leg costs: tips and the bridge's cut. A queued part's is the most it can cost. */
  fee?: string
  feeIsCap?: boolean
  deposits: UnstakeDeposit[]
  /** Where the next search for this leg's deposits starts. */
  scanFrom: string
  /** Every deposit found was claimed into the balance. */
  settled?: boolean
}

export type UnstakePhase = "sending" | "sent" | "failed" | "done"

/** An unstake this device started or found on a rescan. */
export interface UnstakeRecord {
  id: string
  startTime: number
  stakingAccount: Address
  factory: Address
  /** The transaction that runs now: the broadcast of the self-funded leg, or the paid call's burn. */
  phase: UnstakePhase
  /** The UserOp's nonce: a retry signs the same nonce, so at most one attempt runs. */
  userOp: { key: string; nonce: string }
  l2TxHash?: string
  /** The burn's withdrawal record, for a paid call. */
  withdrawalLocalId?: string
  failure?: string
  legs: UnstakeLeg[]
  /** Found by a rescan of chain events, not started here. */
  rescanned?: boolean
}

/** Where a queued part stands. */
export type UnstakeTrancheState =
  | { state: "waiting"; ahead: number }
  | { state: "paying" }
  | { state: "done"; dai: bigint }
