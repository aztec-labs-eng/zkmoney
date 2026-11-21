import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { DoublerLink, DoublerSendOptions } from "../doubler/types.js"

/**
 * A red envelope is one never-deployed contract, like the doubler: its address is a function of its class and keys
 * derived from the link's secret, and its notes are readable by anyone holding the link. The sender funds it once;
 * each account holding the link claims one random share, which a drand round decides. See
 * packages/contracts/doubler/contracts/red_envelope/src/main.nr.
 */

/** What a red envelope link carries: a doubler link's fields, under LinkKind.RedEnvelope. */
export type RedEnvelopeLink = DoublerLink

/** The contract's `Config` and `Greeting` notes. Fixed for the envelope's life. */
export interface RedEnvelopeConfig {
  token: AztecAddress
  /** Where the unclaimed rest goes after the deadline. */
  sender: AztecAddress
  total: bigint
  shares: number
  /** The smallest share, and the step every share is a multiple of: one cent. */
  unit: bigint
  /** Unix seconds. A claim must land before it. */
  expiresAt: bigint
  drandGenesis: bigint
  settleDelay: bigint
  /** The sender's short message; empty when none. */
  message: string
}

/** The contract's `State` note. */
export interface RedEnvelopeState {
  /** What the shares not yet opened hold. */
  remaining: bigint
  sharesLeft: number
  /** Claims settled so far, a claim that came too late included. */
  settled: number
  /** The biggest share so far. */
  best: bigint
  /** What went back to the sender after the deadline; 0n until then. */
  refunded: bigint
}

/** One settled claim, as every link holder sees it: an amount and an order, never a name. */
export interface OpenedShare {
  /** The order the claim settled in, from 0. */
  seq: number
  /** 0n when the claim came after the last share was taken. */
  amount: bigint
  /** Whether this wallet claimed it, from its own claim address. */
  mine: boolean
}

/** A claim waiting for the drand round that splits it. */
export interface PendingClaim {
  mine: boolean
  /** The block holding the claim, once found. */
  block?: number
  /** The first drand round at least settleDelay after that block. */
  targetRound?: bigint
}

/** This wallet's own claim. */
export type MyClaim =
  | { status: "pending"; targetRound?: bigint }
  | { status: "opened"; amount: bigint; seq: number }

/** One read of an envelope. */
export interface RedEnvelopeView {
  config: RedEnvelopeConfig
  state: RedEnvelopeState
  /** Settled claims, in the order they settled. */
  opened: OpenedShare[]
  /** Claims still waiting, in the order the next settle takes them. */
  pending: PendingClaim[]
  /**
   * The round the next settle uses: the latest target round among the claims it takes. Unset with nothing pending,
   * or until every one of those claims' blocks is found.
   */
  nextRound?: bigint
  /** This wallet's claim; unset until it lands, and always for a visitor. */
  mine?: MyClaim
  /** Whether this wallet's account sent the envelope. */
  fromMe: boolean
}

/** A send's hand-back, as the doubler's. */
export type RedEnvelopeSendOptions = DoublerSendOptions

/** A new envelope's terms. */
export interface RedEnvelopeParams {
  total: bigint
  shares: number
  /** At most MAX_MESSAGE_BYTES of UTF-8. */
  message: string
  /** Seconds from now to the claim deadline. */
  ttlSeconds: number
}

/** An envelope this wallet opened: its link and the short-link fragment that shares it. */
export interface CreatedRedEnvelope {
  link: RedEnvelopeLink
  envelope: AztecAddress
  shortFragment: string
}

/** What a settle did: its tx, and this wallet's share when its own claim was in the batch. */
export interface SettleResult {
  txHash: string
  /** This wallet's share, paid straight to its account; unset when its claim was not in this batch. */
  mine?: bigint
}

/** Everything the envelope screens need. Every method reads or writes the real chain. */
export interface RedEnvelopeClient {
  read(): Promise<RedEnvelopeView>
  /**
   * Claims a share for this wallet's account: one sponsored batch, no passkey. Its own claim address receives the
   * share, so link holders never see the account.
   */
  claim(options?: RedEnvelopeSendOptions): Promise<{ txHash: string }>
  /**
   * Settles up to four waiting claims, oldest first, with one drand round once it is out. Anyone holding the link can.
   * This wallet's own share in the batch goes straight to its account.
   */
  settle(options?: RedEnvelopeSendOptions): Promise<SettleResult>
  /** Sends the unclaimed rest back to the sender once the deadline and its grace have passed. Anyone can. */
  refund(options?: RedEnvelopeSendOptions): Promise<{ txHash: string; amount: bigint }>
  /** Moves a share someone else's settle paid to this wallet's claim address home. Returns the amount moved. */
  sweep(options?: RedEnvelopeSendOptions): Promise<bigint>
}
