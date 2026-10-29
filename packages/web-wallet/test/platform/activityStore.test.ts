import { afterEach, describe, expect, it } from "vitest"
import { TRANSACTIONS_STORAGE_KEY } from "@obsidion/front-core"
import { closeSession, switchSession } from "../../src/platform/session"
import { walletStorage } from "../../src/platform/storage/walletStorage"

const pending = {
  id: "op-c",
  operationId: "op-c",
  action: "send",
  token: { address: "0xt", name: "USD", symbol: "USD", decimals: 6, logo: "", amount: 1, price: 1 },
  amountAtomic: "1000000",
  timestamp: 1,
  status: "pending",
  txHash: "",
}

afterEach(closeSession)

describe("the web activity store", () => {
  it("reads the account's legacy rows once", async () => {
    await walletStorage.commitItem(
      `obsidion.acct-c.${TRANSACTIONS_STORAGE_KEY}`,
      JSON.stringify([{ ...pending, id: undefined }]),
    )
    const { activity } = switchSession({ id: "acct-c", prefix: "obsidion.acct-c." })
    await activity.ready
    expect((await activity.get("op-c"))?.amountAtomic).toBe(1_000_000n)
  })
})
