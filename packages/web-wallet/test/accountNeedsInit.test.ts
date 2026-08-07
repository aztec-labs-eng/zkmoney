import { describe, expect, it, vi } from "vitest"
import type { ObsidionAccount } from "@obsidion/sdk"
import { accountNeedsInit } from "../src/features/onboarding/accountSetup"

function fakeAccount(address: string, getIsInitialized: () => Promise<boolean>): ObsidionAccount {
  return { getAddress: () => ({ toString: () => address }), getIsInitialized } as never
}

describe("accountNeedsInit", () => {
  it("caches a confirmed initialized answer and stops re-reading the chain", async () => {
    const read = vi.fn().mockResolvedValue(true)
    const account = fakeAccount("0xa1", read)
    expect(await accountNeedsInit(account)).toBe(false)
    expect(await accountNeedsInit(account)).toBe(false)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it("re-asks while the account still needs init, so a landed setup flips the answer", async () => {
    const read = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const account = fakeAccount("0xa2", read)
    expect(await accountNeedsInit(account)).toBe(true)
    expect(await accountNeedsInit(account)).toBe(false)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it("assumes initialized on a failed read but never pins that answer", async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error("node down")).mockResolvedValueOnce(false)
    const account = fakeAccount("0xa3", read)
    expect(await accountNeedsInit(account)).toBe(false)
    // The failure was not cached — the next call re-reads and gets the real answer.
    expect(await accountNeedsInit(account)).toBe(true)
    expect(read).toHaveBeenCalledTimes(2)
  })
})
