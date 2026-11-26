import { describe, expect, it } from "vitest"
import { memoryBackend, openDatabase } from "@obsidion/front-core"
import { deviceState } from "../../../src/platform/storage/deviceKeys"
import { lastNetwork, rememberNetwork } from "../../../src/platform/storage/lastNetwork"

describe("lastNetwork", () => {
  it("reads back the network last remembered for each flow", async () => {
    const db = openDatabase(memoryBackend())
    const device = deviceState(db, () => false)
    await device.load()
    expect(lastNetwork(device.get().lastDepositNetwork)).toBeUndefined()
    rememberNetwork(db, "lastDepositNetwork", 8453)
    rememberNetwork(db, "lastDepositNetwork", 42161)
    rememberNetwork(db, "lastWithdrawNetwork", 1)
    await db.write(async () => {})
    expect(lastNetwork(device.get().lastDepositNetwork)).toBe(42161)
    expect(lastNetwork(device.get().lastWithdrawNetwork)).toBe(1)
  })

  it("ignores a stored value that is not a chain id", () => {
    for (const bad of [null, "", "abc", "0", "-1", "1.5"]) {
      expect(lastNetwork(bad)).toBeUndefined()
    }
  })
})
