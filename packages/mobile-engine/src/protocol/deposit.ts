/**
 * Putting funds in from Ethereum: a single-use address the person sends a coin to from their own
 * wallet or exchange, and what reached it. Each block names the issue that fills it (MOB-19).
 */

import type { EngineFailure } from "../protocol"
import type { EngineAmount } from "./activity"

/** A coin the deployment takes at a deposit address on Ethereum. DEP.6. */
export interface DepositCoin {
  /** The ERC-20's address on Ethereum. Every action names the coin by it. */
  token: string
  symbol: string
  decimals: number
  /** The token the balance gains. */
  settlesIn: string
  /** The address swaps the coin into `settlesIn` before the deposit. */
  swapped: boolean
}

/** What one deposit of a coin may carry, and what it costs. DEP.6. */
export interface DepositLimits {
  token: string
  /** Less is never credited. */
  minimum: EngineAmount
  /** The most one deposit can carry right now. Absent while unread. */
  limitNow?: EngineAmount
  /** What the sweep keeps. Absent while unread. */
  fee?: EngineAmount
  /** About how long a deposit takes to reach the balance. */
  arrivalMinutes?: number
  /** The network's shared deposit capacity: `unknown` when its read failed. */
  capacity: "ok" | "checking" | "low" | "none" | "unknown"
}

/**
 * The sponsored transaction that tells the relayer an address exists. Funds sent before it lands
 * wait at the address. DEP.5.
 */
export interface AddressBroadcast {
  /** `proving`: the page is building it. `sent`: the node took it. */
  state: "queued" | "proving" | "sent" | "landed"
  /** Its last attempt failed. It is tried again. */
  failed?: true
  /** What a queued one waits for. */
  wait?: "registration" | "balanceMove"
}

/** The address the person was shown. The page holds it until they drop it. DEP.5, DEP.9. */
export interface DepositAddress {
  address: string
  /** The name it pays, such as `alice.zk.money`. Display only. */
  name: string
  /** A published address from the pool, a pool address still publishing, or a new one. */
  source: "pool" | "filling" | "derived"
  /** Absent until the page has read the account's records, as just after a launch. */
  broadcast?: AddressBroadcast
  /** `spotted`: funds reached the address. `arrived`: the balance holds them. DEP.9. */
  phase: "ready" | "spotted" | "arrived"
  /**
   * What reached the address, once spotted: in the token its deposit settles in when the address
   * swaps, as Activity counts it. Absent while no read names the token. DEP.9.
   */
  spotted?: EngineAmount & { token: string }
  /**
   * Why spotted funds still at the address aren't credited as they are: over what one deposit may
   * carry, or over what the network's capacity takes now. Read while a screen watches, and on a
   * check. DEP.9.
   */
  problem?: "limit" | "capacity"
  /**
   * What the balance gains from spotted funds: the sweep's net once it names its fee, else what
   * reached the address less the fee read when it was spotted. Absent while unknown, and for a coin
   * the address swaps until the swap runs. DEP.9.
   */
  arriving?: EngineAmount & { token: string }
  /** About how long until the balance holds spotted funds, as of their last read. DEP.9. */
  arrivalMinutes?: number
  /** What the balance received, once arrived: what reached the address while the fee is unknown. DEP.9. */
  arrived?: EngineAmount & { token: string }
}

/** The shown address's balance on Ethereum, read every few seconds while a screen watches. DEP.9. */
export interface DepositWatch {
  /** In the token the address's deposit settles in, as `spotted` counts it. */
  held: EngineAmount & { token: string }
  /** When the last read landed, in ms since 1970. Absent until the address's first read. */
  readAt?: number
  /** The last check's read didn't land. A later read clears it. */
  failed?: true
}

/** The account's deposit, as the deposit screens draw it. */
export interface EngineDeposit {
  /** The coins, in the order to offer them. Absent until read. DEP.6. */
  coins?: DepositCoin[]
  /** The limits of the coin last asked for. DEP.6. */
  limits?: DepositLimits
  /** The page is handing out an address. DEP.5. */
  handingOut?: true
  /** A new address waits until one of the last ones shown is published. DEP.5. */
  capped?: true
  address?: DepositAddress
  /** Present while a screen watches the address, once the coins are read. DEP.9. */
  watch?: DepositWatch
  /** Why the last action failed. The next action clears it. */
  failure?: EngineFailure
}

/** One step of a deposit. None asks for a signature. */
export type DepositAction =
  /** Reads the coins again, as after a failed read. DEP.6. */
  | { action: "coins" }
  /** Reads a coin's limits and the network's capacity for it. DEP.6. */
  | { action: "limits"; token: string }
  /** Hands out an address, or keeps the one held. DEP.5. */
  | { action: "address" }
  /** Lets the held address go: the next hand-out gives a new one. DEP.5. */
  | { action: "dropAddress" }
  /** Starts or stops reading the held address's balance every few seconds. DEP.9. */
  | { action: "watch"; on: boolean }
  /** Reads the held address's balance now, and what its funds come to. DEP.9. */
  | { action: "check" }
  /** Reads again why a funded deposit is still waiting. DEP.10. */
  | { action: "recheck"; sipaAddress: string }

export interface DepositRequests {
  /** Its reply is null once the action is done: `EngineState.account.deposit` shows the outcome. */
  depositAction: { params: DepositAction; result: null }
}
