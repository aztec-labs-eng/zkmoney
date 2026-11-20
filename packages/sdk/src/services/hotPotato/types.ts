import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { CreatedDoublerGame, DoublerLink, DoublerSendOptions } from "../doubler/types.js"

/**
 * Hot potato is one never-deployed contract, like the doubler: its address follows from its class and keys derived
 * from the link's secret, and its state is a private note anyone holding the link can read. See
 * packages/contracts/doubler/contracts/hot_potato/src/main.nr.
 */

/** A hot potato link carries what a doubler link does, under its own link kind. */
export type HotPotatoLink = DoublerLink

/** The contract's `Config` note. */
export interface HotPotatoConfig {
  token: AztecAddress
  /** The account that opened the game: it takes the fee, and cancels a game nobody grabbed. */
  admin: AztecAddress
  /** What the opener put in the pot. */
  seed: bigint
  /** The first grab's price. */
  price: bigint
  /** How much each grab raises the price, in basis points of the price it paid. */
  stepBps: bigint
  /** The opener's cut of the pot, in basis points. */
  feeBps: bigint
  /** Seconds the potato must sit in one hand, from the timestamp of the block holding its grab. */
  timer: bigint
}

/** The contract's `Game` note. */
export interface HotPotatoGame {
  /** Every token paid in. Once the game is over, the pot it paid out. */
  pot: bigint
  /** What the next grab pays. */
  price: bigint
  /** What the holder paid; 0n before the first grab. */
  paid: bigint
  /** The holder's one-time account, or zero before the first grab. Never a main account. */
  holder: AztecAddress
  grabs: bigint
  /** Settled or cancelled. */
  over: boolean
}

/** The block holding the last grab, which starts the timer. */
export interface GrabBlock {
  block: number
  /** The block's timestamp, unix seconds. */
  timestamp: bigint
}

/** One read of a game. */
export interface HotPotatoState {
  game: HotPotatoGame
  config: HotPotatoConfig
  /** Unset before the first grab, and until the node has the last grab's block. */
  lastGrab?: GrabBlock
  /** When the holder wins, unix seconds: the last grab's block timestamp plus the timer. */
  deadline?: bigint
  /** The latest block's timestamp when the game was read, unix seconds; set while the clock runs. */
  chainTime?: bigint
  /** Whether this wallet holds the potato, from one of its own one-time accounts; false without a signer. */
  mine: boolean
  /** Whether this wallet opened the game. */
  opener: boolean
  /** What this wallet's winning one-time account still holds once the game is settled: `sweep` moves it. */
  winnings: bigint
}

/** A grab of a game, read off its notes. */
export interface PastGrab {
  /** 0 for the first grab. */
  grab: bigint
  paid: bigint
  /** Whether this wallet made it; false without a signer. */
  mine: boolean
}

/** What a settle paid. */
export interface HotPotatoResult {
  /** What the holder's one-time account received: the pot less the fee. */
  payout: bigint
  fee: bigint
  /** Whether this wallet held the potato. */
  mine: boolean
}

/** A new game's terms. */
export interface HotPotatoParams {
  /** What the opener puts in the pot from the main account; 0n for none. */
  seed: bigint
  price: bigint
  stepBps: bigint
  feeBps: bigint
  /** Seconds. */
  timer: bigint
}

export type HotPotatoSendOptions = DoublerSendOptions

/** A grab's options: a send's, and a call once the passkey approves the funding, before the proof begins. */
export interface HotPotatoGrabOptions extends HotPotatoSendOptions {
  onAuthorized?: () => void
}

export type CreatedHotPotatoGame = CreatedDoublerGame

/** Everything the hot potato screens need. Every method reads or writes the real chain; nothing is simulated. */
export interface HotPotatoClient {
  state(): Promise<HotPotatoState>
  /** The game's grabs, newest first. */
  history(): Promise<PastGrab[]>
  /**
   * Readies a grab at `expectedPrice`: its one-time account registered and its stake approved, so `grab` sends straight
   * after the passkey. Call it once the price is known; `grab` prepares what it needs when this has not run.
   */
  prepare(expectedPrice: bigint): Promise<void>
  /**
   * Pays `expectedPrice` into the pot from a fresh one-time account funded from the main account, in one
   * ClaimFPC-sponsored batch. Refuses before signing when the price moved or the timer ran out.
   */
  grab(
    expectedPrice: bigint,
    options?: HotPotatoGrabOptions,
  ): Promise<{ txHash: string; grab: bigint }>
  /** Pays the holder once the timer has run out. Anyone holding the link with an account can. */
  settle(options?: HotPotatoSendOptions): Promise<HotPotatoResult>
  /** Moves this wallet's winnings from its one-time account to the main account. Returns the amount; 0n for none. */
  sweep(options?: HotPotatoSendOptions): Promise<bigint>
  /** Ends a game nobody grabbed and returns its seed to the opener, who alone can. */
  cancel(options?: HotPotatoSendOptions): Promise<string>
}
