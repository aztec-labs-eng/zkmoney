import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("../src/config/env", () => ({
  getConfig: () => ({ oxideProfile: { portal: "0x" + "AA".repeat(20) } }),
}))

const { walletStorage } = await import("../src/platform/storage/walletStorage")
const { webStorage } = await import("../src/platform/storage/WebStorageAdapter")
const { acquireUpgradeLock, checkUpgradeLock, releaseUpgradeLock, upgradeLock, useUpgradeLock } =
  await import("../src/features/migration/upgradeLock")

const ACCOUNT = "0xabc"

afterEach(() => {
  vi.restoreAllMocks()
  walletStorage.removeItem(`webwallet.upgradeLock/${ACCOUNT}`)
  walletStorage.removeItem(`webwallet.version/${ACCOUNT}`)
})

describe("the upgrade lock", () => {
  it("reads as held until its release is saved, and stays held when saving fails", async () => {
    await acquireUpgradeLock(ACCOUNT, 7n)
    const commit = walletStorage.commitTransaction.bind(walletStorage)
    let save!: () => void
    // As the store does: reads see the write at once, and a write that fails to save is dropped.
    vi.spyOn(walletStorage, "commitTransaction").mockImplementationOnce(async (ops) => {
      const before = ops.map(([key]) => [key, walletStorage.getItem(key)] as const)
      for (const [key, value] of ops)
        value === null ? walletStorage.removeItem(key) : walletStorage.setItem(key, value)
      await new Promise<void>((resolve) => (save = resolve))
      for (const [key, value] of before)
        value === null ? walletStorage.removeItem(key) : walletStorage.setItem(key, value)
      throw new Error("disk full")
    })

    const released = releaseUpgradeLock(ACCOUNT)
    expect(upgradeLock(ACCOUNT)).toEqual({ state: "held", main: 7n })
    save()
    await expect(released).rejects.toThrow("disk full")
    expect(upgradeLock(ACCOUNT)).toEqual({ state: "held", main: 7n })

    vi.mocked(walletStorage.commitTransaction).mockImplementationOnce(commit)
    await releaseUpgradeLock(ACCOUNT)
    expect(upgradeLock(ACCOUNT)).toEqual({ state: "released" })
  })

  it("keeps the figure the first start held", async () => {
    await acquireUpgradeLock(ACCOUNT, 7n)
    await acquireUpgradeLock(ACCOUNT, 9n)

    expect(upgradeLock(ACCOUNT)).toEqual({ state: "held", main: 7n })
  })

  it("stays unread until the account's runs are read", async () => {
    let read = () => false
    function Probe() {
      const { checked } = useUpgradeLock("0xdef")
      read = () => checked
      return null
    }
    const root = createRoot(document.createElement("div"))
    act(() => root.render(createElement(Probe)))
    vi.spyOn(webStorage, "getItem").mockRejectedValueOnce(new Error("store closed"))

    await act(async () => expect(checkUpgradeLock("0xdef")).rejects.toThrow("store closed"))
    expect(read()).toBe(false)
    await act(async () => checkUpgradeLock("0xdef"))
    expect(read()).toBe(true)
    act(() => root.unmount())
  })
})
