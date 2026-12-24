import { Network } from "@obsidion/core/constants"
import { UNREAD, type QueryFactory } from "../runtime/query"
import type { PublicClient } from "viem"

const POLL_MS = 60_000

export type HighFees = ReturnType<typeof highFees>

/** The fee read Home warns on, read every minute while a notice subscribes. */
export function highFees(
  query: QueryFactory,
  l1: { network: Network; publicClient: () => Pick<PublicClient, "getGasPrice"> },
) {
  let client: Pick<PublicClient, "getGasPrice"> | undefined
  return {
    /** L1 gas price in wei; never read on the sandbox, whose price says nothing about real fees. */
    gasPrice:
      l1.network === Network.SANDBOX
        ? UNREAD
        : query("l1GasPrice", {
            load: () => (client ??= l1.publicClient()).getGasPrice(),
            poll: POLL_MS,
          })(),
  }
}
