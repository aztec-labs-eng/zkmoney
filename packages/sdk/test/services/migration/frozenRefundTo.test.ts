import { describe, expect, it, vi } from "vitest"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { L1OperationCondition } from "@obsidion/l1-contracts/l1_operation_calldata.js"
import { WITHDRAW_RELAYER_TIP as TIP } from "@obsidion/core/constants"

import { FrozenWithdrawalSource } from "../../../src/services/migration/FrozenWithdrawalSource.js"

const addr = (byte: string) => `0x${byte.repeat(20)}` as `0x${string}`
const TO = addr("12")
const PORTAL = addr("51")
const deposit = (id: string, amount: bigint) => ({
  id,
  amount: String(amount),
  kind: "frozen-deposit" as const,
  leafIndex: `${id}-leaf`,
})

/** A source whose destination publishes no migration route, which a withdrawal never needs. */
function fixture(candidates: ReturnType<typeof deposit>[], call = vi.fn(async () => ({}))) {
  const build = vi.fn(async ({ ids }: { ids: string[] }) => ({
    amount: ids.reduce((sum, id) => sum + BigInt(candidates.find((c) => c.id === id)!.amount), 0n),
    operation: {
      target: EthAddress.fromString(PORTAL),
      payoutToken: EthAddress.fromString(addr("da")),
      calldata: Buffer.from("1234", "hex"),
      condition: L1OperationCondition.immediate(),
    },
  }))
  const sendTx = vi.fn(
    async (_payload: unknown, opts: { onTxHash(hash: string): Promise<void> }) => {
      await opts.onTxHash(`0x${String(sendTx.mock.calls.length).padStart(64, "0")}`)
    },
  )
  const source = new FrozenWithdrawalSource({
    owner: addr("0a"),
    runtime: {
      identity: "frozen",
      validate: async () => {},
      candidates: async () => ({
        maxNotesPerBatch: 2,
        maxBatchAmount: 1000n * TIP,
        candidates,
        waiting: 7n,
      }),
      build,
      refunded: async () => false,
    },
    destinationAsset: addr("01"),
    registered: { user: AztecAddress.ZERO, policy: {} },
    client: { call },
    wallet: { sendTx },
  } as never)
  return { source, build, sendTx, call }
}

describe("refunding a frozen source to an L1 address", () => {
  it("spends no sponsored send on a refund that would revert on L1", async () => {
    const { source, sendTx } = fixture(
      [deposit("a", 20n * TIP)],
      vi.fn(async () => {
        throw new Error("execution reverted")
      }),
    )

    await expect(source.refundTo(TO, TIP)).rejects.toThrow("execution reverted")
    expect(sendTx).not.toHaveBeenCalled()
  })
})

describe("a frozen source opened for a withdrawal", () => {
  it("moves nothing in an upgrade run", async () => {
    const { source } = fixture([deposit("a", 20n * TIP)])

    await expect(source.state()).rejects.toThrow("moves nothing in an upgrade run")
    await expect(source.recoverRemaining()).rejects.toThrow("moves nothing in an upgrade run")
    await expect(source.remainingComplete()).rejects.toThrow("moves nothing in an upgrade run")
  })
})
