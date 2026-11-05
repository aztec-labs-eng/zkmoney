import { afterEach, describe, expect, it, vi } from "vitest"
import {
  lastDepositNetwork,
  rememberDepositNetwork,
} from "../../../src/platform/storage/lastDepositNetwork"
import { removeOldWalletKeys } from "../../../src/platform/storage/rollupStorage"

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe("lastDepositNetwork", () => {
  it("reads back the network last remembered", () => {
    expect(lastDepositNetwork()).toBeUndefined()
    rememberDepositNetwork(8453)
    rememberDepositNetwork(42161)
    expect(lastDepositNetwork()).toBe(42161)
  })

  it("is a device key, so the cleanup of old wallet state keeps it", () => {
    rememberDepositNetwork(8453)
    removeOldWalletKeys()
    expect(lastDepositNetwork()).toBe(8453)
  })

  it("ignores a stored value that is not a chain id", () => {
    for (const bad of ["", "abc", "0", "-1", "1.5"]) {
      localStorage.setItem("webwallet.deposit.lastNetwork", bad)
      expect(lastDepositNetwork()).toBeUndefined()
    }
  })

  it("reads none and saves nothing when storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied")
    })
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied")
    })
    expect(() => rememberDepositNetwork(8453)).not.toThrow()
    expect(lastDepositNetwork()).toBeUndefined()
  })
})
