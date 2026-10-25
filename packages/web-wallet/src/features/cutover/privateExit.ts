/**
 * The zk.money withdrawal route: every frozen note refunded to an address the user names, the
 * refund carried by a broadcast on v6 so nothing on Ethereum ties the address to the account, and
 * a fixed relayer tip taken from the amount. The engine for it (a frozen refund built for a named
 * recipient and broadcast through the destination, as the upgrade's batches are) is not in the
 * sdk yet: this seam is where it plugs in, and until then the route reports itself unavailable.
 */
import { parseUnits, type Address } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"

/** The fixed fee, taken from the amount. */
export const ZK_MONEY_FEE = parseUnits("0.35", DEFAULT_DECIMALS)
export const ZK_MONEY_FEE_LABEL = "$0.35"

export type PrivateExitPhase = "proving" | "sending" | "confirming" | "done"

export interface PrivateExitProgress {
  phase: PrivateExitPhase
  /** The L1 transaction, once sent. */
  hash?: string
  /** When the send went out, ms: the page says so once it runs long. */
  sentAt?: number
}

export class PrivateExitUnavailable extends Error {
  constructor() {
    super(
      "Withdrawing privately through zk.money is not available yet. Pay with your wallet instead.",
    )
    this.name = "PrivateExitUnavailable"
  }
}

export async function runPrivateExit(
  _input: { to: Address; amount: bigint },
  _onProgress: (progress: PrivateExitProgress) => void,
): Promise<PrivateExitProgress> {
  throw new PrivateExitUnavailable()
}
