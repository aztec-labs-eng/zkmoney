import { afterEach, describe, expect, it, vi } from "vitest"
import { setActiveRollup } from "../../../src/platform/storage/rollupStorage"
import {
  beforePageExit,
  closeWalletStore,
  confirmPageExit,
  leavePage,
  openWalletStore,
  reloadPage,
  walletStorage,
} from "../../../src/platform/storage/walletStorage"
import { sandboxProfile } from "../../fixtures/sandboxProfile"
import { testWalletDbs } from "../../support/fakeWalletDb"

const dbs = testWalletDbs()
const ROLLUP = "1821665230"

async function reopen() {
  await closeWalletStore()
  setActiveRollup(ROLLUP)
  await openWalletStore(ROLLUP, { persistent: true })
}

afterEach(() => {
  localStorage.clear()
  setActiveRollup(sandboxProfile().shared.rollupVersion)
})

describe("beforePageExit", () => {
  it("stops each OPFS writer in order, then saves their writes, before the page navigates", async () => {
    await reopen()
    const order: string[] = []
    const assign = vi.fn(() => order.push("navigate"))
    vi.stubGlobal("location", { assign })
    dbs.onApply = async () => void order.push("save")
    // The first writer saves its last record as it stops.
    const offs = [
      beforePageExit(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
        walletStorage.setItem("k", "v")
        order.push("session")
      }),
      beforePageExit(() => void order.push("pxe")),
    ]
    try {
      await leavePage("/claim")
      expect(order.filter((step) => step !== "save")).toEqual(["session", "pxe", "navigate"])
      expect(order.indexOf("save")).toBeGreaterThan(order.indexOf("session"))
      expect(order.indexOf("save")).toBeLessThan(order.indexOf("navigate"))
    } finally {
      offs.forEach((off) => off())
      dbs.onApply = undefined
      vi.unstubAllGlobals()
    }
  })

  it("gives up a step that never finishes after the stall bound", async () => {
    await reopen()
    vi.useFakeTimers()
    const assign = vi.fn()
    vi.stubGlobal("location", { assign })
    vi.spyOn(console, "error").mockImplementation(() => {})
    const off = beforePageExit(() => new Promise<void>(() => {}))
    try {
      const leaving = leavePage("/claim")
      await vi.advanceTimersByTimeAsync(4_999)
      expect(assign).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await leaving
      expect(assign).toHaveBeenCalledWith("/claim")
    } finally {
      off()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it("leaves after a step that fails, and runs the steps after it", async () => {
    await reopen()
    const assign = vi.fn()
    vi.stubGlobal("location", { assign })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const next = vi.fn()
    const offs = [
      beforePageExit(() => {
        throw new Error("worker gone")
      }),
      beforePageExit(next),
    ]
    try {
      await leavePage("/claim")
      expect(next).toHaveBeenCalled()
      expect(assign).toHaveBeenCalledWith("/claim")
    } finally {
      offs.forEach((off) => off())
      vi.unstubAllGlobals()
    }
  })

  it("runs no step once it is removed", async () => {
    await reopen()
    vi.stubGlobal("location", { assign: vi.fn() })
    const step = vi.fn()
    beforePageExit(step)()
    try {
      await leavePage("/claim")
      expect(step).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("stops nothing and stays when a check keeps the page", async () => {
    await reopen()
    const reload = vi.fn()
    vi.stubGlobal("location", { reload })
    const step = vi.fn()
    const offs = [beforePageExit(step), confirmPageExit(() => false)]
    try {
      await reloadPage()
      expect(step).not.toHaveBeenCalled()
      expect(reload).not.toHaveBeenCalled()
    } finally {
      offs.forEach((off) => off())
      vi.unstubAllGlobals()
    }
  })
})
