import type { L1Call } from "@obsidion/l1-contracts/l1_call.js"
import { numberToHex, type Address, type PublicClient } from "viem"
import { findBalanceOfSlot, mappingSlot } from "../oxide/holdings/balanceSlot.js"

/**
 * The sweep reverts in its simulation, so a relayer's run of it would fail. A read that does not
 * complete throws its own error instead, since it says nothing about the sweep.
 */
export class RevertingSweepError extends Error {
  constructor(message: string, cause: Error) {
    super(message, { cause })
    this.name = "RevertingSweepError"
  }
}

/**
 * Runs a rotation's sweep as the `RelayExecutor` calls it, with the SIPA given `funding` of the
 * token by storage override. Throws `RevertingSweepError` when the sweep reverts.
 */
export async function simulateBackupSweep(
  client: Pick<PublicClient, "simulateBlocks" | "readContract">,
  args: {
    /** The sweep, as its relay request names it. */
    call: L1Call
    relayExecutor: Address
    sipa: Address
    token: Address
    /** The token the SIPA holds when it is swept. */
    funding: bigint
  },
): Promise<void> {
  const balanceOfSlot = await findBalanceOfSlot(client, args.token)
  const [block] = await client.simulateBlocks({
    blocks: [
      {
        stateOverrides: [
          {
            address: args.token,
            stateDiff: [
              {
                slot: mappingSlot(args.sipa, balanceOfSlot),
                value: numberToHex(args.funding, { size: 32 }),
              },
            ],
          },
        ],
        calls: [{ account: args.relayExecutor, to: args.call.to, data: args.call.data }],
      },
    ],
  })
  const run = block?.calls[0]
  if (!run) throw new Error("The backup sweep's simulation returned no call")
  if (run.status === "failure") {
    throw new RevertingSweepError(`The backup sweep does not run: ${run.error.message}`, run.error)
  }
}
