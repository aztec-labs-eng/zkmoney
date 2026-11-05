import { describe, expect, it } from "vitest"
import { openDatabase } from "../../../src/engine/database"
import { WalletError } from "../../../src/engine/errors"
import { memoryBackend } from "../../../src/engine/memoryBackend"
import { createWithdrawals } from "../../../src/engine/withdrawals"
import { runWithdrawalBurn } from "../../../src/core/services/bridge/runWithdrawalBurn"
import type { WithdrawalBurnInput } from "../../../src/core/services/bridge/runWithdrawalBurn"

const HASH = `0x${"bb".repeat(32)}`
const CANCEL = new Error("cancelled")

function burn(over: Partial<WithdrawalBurnInput<{ txHash: string; blockNumber: number }>> = {}) {
  const db = openDatabase(memoryBackend())
  const store = createWithdrawals({ db })
  const input: WithdrawalBurnInput<{ txHash: string; blockNumber: number }> = {
    store,
    node: { getTxReceipt: async () => ({ status: "dropped" } as never) },
    networkId: "sandbox",
    operationId: "op-1",
    localId: "wdraw_a",
    record: {
      recipient: "0x00000000000000000000000000000000000000e1",
      recipientProvenance: "saved-recipient",
      amount: "10",
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      phase: "submitting",
      startTime: 1,
    },
    burn: async (_record, onTxHash) => {
      await onTxHash(HASH)
      return { txHash: HASH, blockNumber: 4 }
    },
    isCancelled: (error) => error === CANCEL,
    failure: () => ({ code: "withdrawal.failed" }),
    conflict: (txHash) => new WalletError("tx.failed", txHash),
    wake: () => {},
    ...over,
  }
  return { db, store, run: () => runWithdrawalBurn(input) }
}

describe("runWithdrawalBurn", () => {
  it("seeds nothing when the caller's own records fail to stage in the seed's write", async () => {
    const { db, store, run } = burn()
    const failing = burn({
      store,
      seed: {
        db,
        stage: async () => {
          throw new WalletError("invariant", "stage")
        },
        unstage: async () => {},
      },
    })
    await expect(failing.run()).rejects.toMatchObject({ code: "invariant" })
    expect(await store.get("wdraw_a")).toBeUndefined()
    expect((await run()).record.phase).toBe("l2_mined")
  })

  it("drops the seed of a cancelled burn and fails one that threw otherwise", async () => {
    const cancelled = burn({ burn: async () => Promise.reject(CANCEL) })
    await expect(cancelled.run()).rejects.toBe(CANCEL)
    expect(await cancelled.store.get("wdraw_a")).toBeUndefined()

    const thrown = burn({ burn: async () => Promise.reject(new Error("proof")) })
    await expect(thrown.run()).rejects.toThrow()
    expect(await thrown.store.get("wdraw_a")).toMatchObject({
      phase: "failed",
      failure: { code: "withdrawal.failed" },
    })
  })

  it.each([
    ["cancelled", CANCEL, undefined],
    [
      "refused for a conflicting note",
      new Error(`Nullifier conflict with existing tx ${HASH}`),
      undefined,
    ],
    ["failed", new Error("proof"), "staged"],
  ])("drops the caller's records with the seed of a burn %s", async (_, error, kept) => {
    const { db, store } = burn()
    const staged = burn({
      store,
      burn: async () => Promise.reject(error),
      seed: {
        db,
        stage: async (record, w) => w.put(`own/${record.localId}`, "staged"),
        unstage: async (record, w) => w.remove(`own/${record.localId}`),
      },
    })
    await expect(staged.run()).rejects.toThrow()
    expect(await db.get("own/wdraw_a")).toBe(kept)
  })
})
