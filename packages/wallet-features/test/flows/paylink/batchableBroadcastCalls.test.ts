import { describe, expect, it } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import { batchableBroadcastCalls } from "../../../src/flows/paylink/sponsoredPaylink"

describe("a registration broadcast's calls for its claim's batch", () => {
  it("gives the calls to the batch", async () => {
    const calls = [{}] as never[]
    expect(await batchableBroadcastCalls(async () => calls)).toBe(calls)
  })

  it("gives none when the calls fit no sponsored tx, so the broadcast goes out alone", async () => {
    const tooLarge = async () => {
      throw new WalletError("deposit.broadcastTooLarge", "6 calls")
    }
    expect(await batchableBroadcastCalls(tooLarge)).toBeUndefined()
  })

  it("keeps any other failure", async () => {
    const failed = new WalletError("config.invalid", "no table")
    await expect(
      batchableBroadcastCalls(async () => {
        throw failed
      }),
    ).rejects.toBe(failed)
  })
})
