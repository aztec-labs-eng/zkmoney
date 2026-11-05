import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { AztecSQLiteOPFSStore } from "@aztec-labs/kv-store/sqlite-opfs"
import { describe, expect, it, vi } from "vitest"
import { resetModulesAsActiveTab } from "../support/activeTab"

// The first test loads the whole session module graph.
vi.setConfig({ testTimeout: 30_000 })

const pxeBoot = {
  kind: "pxe" as const,
  store: {} as AztecSQLiteOPFSStore,
  identity: { l1ChainId: 1, rollupVersion: "1", rollupAddress: "0xa", inboxAddress: "0xb" },
  bootStartedAt: 0,
  attempts: 1,
}

/** A fresh page with its session open; `order` records each stop as it happens. */
async function openPage() {
  await resetModulesAsActiveTab()
  const { openTestSession } = await import("../support/session")
  const { stopPageWork } = await import("../../src/app/sessionDeps")
  const { startPageWallet } = await import("../../src/platform/wallet")
  const order: string[] = []
  const session = openTestSession()
  const close = session.close.bind(session)
  vi.spyOn(session, "close").mockImplementation(() => {
    order.push("session")
    close()
  })
  /** Starts the page's PXE boot, which finishes once `booted` resolves. */
  const boot = async (booted: Promise<void> = Promise.resolve()) => {
    const pxe = { stop: async () => void order.push("pxe") }
    const create = vi.fn(async () => {
      await booted
      return { node: {}, pxe } as never
    })
    const wallet = startPageWallet({} as AztecNode, pxeBoot, create)
    wallet.demand()
    await vi.waitFor(() => expect(create).toHaveBeenCalled())
    return wallet
  }
  return { order, boot, stopPageWork }
}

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
