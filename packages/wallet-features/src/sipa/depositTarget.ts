import type { Address } from "viem"

export interface DepositAddress {
  /** The L1 SIPA address a sender funds. */
  address: Address
  /** The wallet's name, e.g. "alice.sandbox.oxide" — display only; nothing derives from it. */
  name: string
  /**
   * Settles once the address's broadcast, owed when it was handed out, landed. Absent when the
   * address is known published. Funds sent before it settles are not lost — they sit at the
   * counterfactual address until the relayer is told about it — but they are not swept either.
   * Throws `registration.pending` while no rail can pay for the broadcast, and the attempt's
   * error once one fails; the broadcast stays owed either way.
   */
  publish?: () => Promise<void>
  /**
   * No broadcast names the address, and none is owed until it is funded: a relay deployment's
   * address, whose sweep is published once the wallet sees funds there.
   */
  unpublished?: boolean
  /** How it was handed out: a landed pool entry, a pool fill still proving, or a derivation. */
  source?: "pool" | "filling" | "derived"
}

/**
 * An address on screen. `publishing`: its broadcast has not landed. It shows, copies and funds all
 * the same: funds wait at the address until it lands. `withheld`: it waits on its broadcast before
 * any surface offers it, so nothing shows, copies or funds it until the broadcast lands. `paused`:
 * registrations are paused, so nothing shows, copies or funds it until they resume. `sending`: a
 * transfer this wallet sent to it may still land, so nothing copies or funds it until the transfer
 * lands or is gone.
 */
export type ShownAddress = DepositAddress & {
  publishing?: boolean
  withheld?: boolean
  paused?: boolean
  sending?: boolean
}

/**
 * An address the deposit screen funds instead of a fresh deposit address: a registration's. It says
 * only what its sweep needs; the screen keeps the transfer, the funding checks, the unresolved-send
 * hold and capacity. Amounts are in the settlement token's base units.
 */
export interface DepositTarget {
  kind: "registration"
  address: ShownAddress
  /** What the sweep takes. Fixed by the target, so the funding sheet never reads it again. */
  fee?: bigint
  /** The least the address must hold for its sweep; less waits there. */
  floor?: bigint
  /** The least to send. */
  ask?: bigint
  /** What the address already holds. */
  held?: bigint
}

/**
 * A settlement-token amount in the picked coin's units: the ask is priced in the settlement token,
 * and any stablecoin funds it one to one, in its own units.
 */
export const settledInCoin = (
  settled: bigint,
  decimals: { coin: number; settlement: number },
): bigint => (settled * 10n ** BigInt(decimals.coin)) / 10n ** BigInt(decimals.settlement)
