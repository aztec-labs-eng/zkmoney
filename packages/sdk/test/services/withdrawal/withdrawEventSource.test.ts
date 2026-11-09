// A burn whose executor's terms do not read, or whose tx the node has not indexed, is reported
// unread, so a replay retries it.
import { describe, expect, it } from "vitest"
import { getAddress, type Address } from "viem"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { readRecoveredWithdrawals } from "../../../src/services/withdrawal/withdrawEventSource.js"
import type { WithdrawalExecutor } from "../../../src/oxide/withdrawal/withdrawalExecutor.js"

const PORTAL = getAddress(`0x${"0a".repeat(20)}`)
const EXECUTOR = getAddress(`0x${"e0".repeat(20)}`)
const TX = TxHash.fromField(new Fr(7n))
const UNINDEXED = TxHash.fromField(new Fr(8n))
const BROKEN = TxHash.fromField(new Fr(9n))

/** One burn naming EXECUTOR, one failure the node has not indexed, and one it has. */
const recovered = {
  withdrawals: [
    {
      txHash: TX,
      messageHash: new Fr(1n),
      finalizationData: { executor: EthAddress.fromString(EXECUTOR), amount: 5n, proverTip: 0n },
      memo: [],
    },
  ],
  failures: [
    { txHash: UNINDEXED, reason: "no effect" },
    { txHash: BROKEN, reason: "bad chunk" },
  ],
} as unknown as Parameters<typeof readRecoveredWithdrawals>[0]

const node = {
  getTxEffect: async (tx: TxHash) => (tx.equals(BROKEN) ? {} : undefined),
  getTxReceipt: async () => ({ blockNumber: 3 }),
} as unknown as Parameters<typeof readRecoveredWithdrawals>[1]["node"]

const read = (readExecutor: (address: Address) => Promise<WithdrawalExecutor>) =>
  readRecoveredWithdrawals(recovered, { node, portal: PORTAL, readExecutor })

describe("readRecoveredWithdrawals", () => {
  it("reports a burn unread when its executor's terms fail to read, and skips another portal's", async () => {
    const failed = await read(async () => {
      throw new Error("rpc down")
    })
    expect(failed).toEqual({ withdrawals: [], unread: [UNINDEXED.toString(), TX.toString()] })

    const other = { address: EXECUTOR, kind: "sky", portal: EXECUTOR, fee: 0n } as const
    expect(await read(async () => other)).toEqual({
      withdrawals: [],
      unread: [UNINDEXED.toString()],
    })
  })
})
