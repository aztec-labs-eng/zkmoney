import { createPageWallet } from "@obsidion/front-core"
import { afterEach, describe, expect, it, vi } from "vitest"
import { leaveTestPage, testCore } from "../support/page"

// The first test loads the whole session module graph.
vi.setConfig({ testTimeout: 30_000 })

/** A fresh page with its session open; `order` records each stop as it happens. */
async function openPage() {
  vi.resetModules()
  const { openTestSession } = await import("../support/session")
  const { stopPageWork } = await import("../../src/app/sessionDeps")
  const order: string[] = []
  const session = openTestSession()
  const close = session.close.bind(session)
  vi.spyOn(session, "close").mockImplementation(() => {
    order.push("session")
    close()
  })
  const pageWallet = createPageWallet({ contractService: {} as never })
  /** Starts the page's PXE boot, which finishes once `booted` resolves. */
  const boot = async (booted: Promise<void> = Promise.resolve()) => {
    const pxe = { stop: async () => void order.push("pxe") }
    const open = vi.fn(async () => {
      await booted
      return { node: {}, pxe } as never
    })
    pageWallet.openWallet(open)
    pageWallet.wantWallet()
    await vi.waitFor(() => expect(open).toHaveBeenCalled())
    return pageWallet.wallet
  }
  return {
    order,
    boot,
    stopPageWork: () =>
      stopPageWork({ current: testCore().current, stopWallet: pageWallet.stopWallet }),
  }
}

afterEach(leaveTestPage)

describe("stopPageWork", () => {
  it("stops the session's tasks before the PXE they call", async () => {
    const page = await openPage()
    const wallet = await page.boot()
    await vi.waitFor(() => expect(wallet.get().status).toBe("ready"))
    await page.stopPageWork()
    expect(page.order).toEqual(["session", "pxe"])
  })

  it("stops a PXE that is still booting once its boot ends", async () => {
    const page = await openPage()
    let booted!: () => void
    await page.boot(new Promise<void>((resolve) => (booted = resolve)))
    const stopping = page.stopPageWork()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(page.order).toEqual(["session"])
    booted()
    await stopping
    expect(page.order).toEqual(["session", "pxe"])
  })

  it("stops the session of a page that booted no PXE", async () => {
    const page = await openPage()
    await page.stopPageWork()
    expect(page.order).toEqual(["session"])
  })
})
