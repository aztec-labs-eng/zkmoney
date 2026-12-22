// @vitest-environment node
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { AztecSQLiteOPFSStore } from "@aztec-labs/kv-store/sqlite-opfs"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { testDemo } from "../support/demo"
import { createPageWallet, memoryStore } from "@obsidion/front-core"
import type { TabState } from "../../src/platform/storage/activeTab"
import type { CreateWallet, PxeTarget } from "../../src/platform/wallet"
import { sandboxProfile } from "../fixtures/sandboxProfile"
import { testWalletDbs } from "../support/fakeWalletDb"
import { IPHONE_BB_SETTINGS, onMacUserAgent } from "../support/macUserAgent"

const TARGET: PxeTarget = {
  kind: "pxe",
  store: {} as AztecSQLiteOPFSStore,
  identity: {
    l1ChainId: 31337,
    rollupVersion: "1",
    rollupAddress: "0x" + "a".repeat(40),
    inboxAddress: "0x" + "b".repeat(40),
  },
  bootStartedAt: 0,
  attempts: 1,
}

const DOWNLOAD = () => new TypeError("Failed to fetch dynamically imported module: /pxe.js")
const BOOTED = () => Promise.resolve({ node: {}, advance: async () => {} } as never)

vi.setConfig({ testTimeout: 30_000 })

beforeAll(() => import("../../src/platform/wallet"), 60_000)

let stash: Map<string, string>
let refused: "get" | "remove" | undefined
let reload: ReturnType<typeof vi.fn>
beforeEach(() => {
  stash = new Map()
  refused = undefined
  reload = vi.fn()
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => {
      if (refused === "get") throw new Error("refused")
      return stash.get(key) ?? null
    },
    setItem: (key: string, value: string) => void stash.set(key, value),
    removeItem: (key: string) => {
      if (refused === "remove") throw new Error("refused")
      stash.delete(key)
    },
  })
  vi.stubGlobal("location", { reload })
  vi.stubGlobal("navigator", { userAgent: "node", maxTouchPoints: 0 })
})
afterEach(() => vi.unstubAllGlobals())

async function page(create: CreateWallet) {
  vi.resetModules()
  const storage = await import("../../src/platform/storage/walletStorage")
  storage.__setWalletDbBackendForTests(testWalletDbs())
  await storage.openWalletStore(sandboxProfile().shared.rollupVersion, { persistent: false })
  const wallet = await import("../../src/platform/wallet")
  const { revokeTab } = await import("../../src/platform/storage/activeTab")
  const { createAnalytics } = await import("../../src/lib/analytics")
  const tab = memoryStore<TabState>("active")
  const pageWallet = createPageWallet({ contractService: {} as never })
  pageWallet.openWallet(
    wallet.pxeBoot(
      {} as AztecNode,
      TARGET,
      create,
      tab,
      createAnalytics({} as never, testDemo()),
      () => Date.now(),
    ),
  )
  pageWallet.wantWallet()
  return {
    built: pageWallet.wallet,
    revokeTab: () => revokeTab(tab),
  }
}

async function boot(create: CreateWallet) {
  const reloads = reload.mock.calls.length
  const { built } = await page(create)
  await vi.waitFor(() => {
    expect(built.get().status !== "pending" || reload.mock.calls.length > reloads).toBe(true)
  })
  return { state: built.get() }
}

describe("the page wallet's boot", () => {
  it("times the boot on the page's clock it started on", async () => {
    const { pxeBoot } = await import("../../src/platform/wallet")
    const fireEvent = vi.fn()
    await pxeBoot(
      {} as AztecNode,
      { ...TARGET, bootStartedAt: 1_700_000_000_000 },
      BOOTED,
      memoryStore<TabState>("active"),
      { fireEvent } as never,
      () => 1_700_000_002_345,
    )({} as never)
    expect(fireEvent).toHaveBeenCalledWith(
      "pxe_boot_completed",
      expect.objectContaining({ duration_ms: 2_345 }),
    )
  })

  it("reloads after a failed module download twice, then fails", async () => {
    const create: CreateWallet = () => Promise.reject(new AggregateError([DOWNLOAD()]))
    await boot(create)
    await boot(create)
    expect(reload).toHaveBeenCalledTimes(2)
    expect((await boot(create)).state.status).toBe("failed")
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it("gives a boot after a successful one its own two reloads", async () => {
    const fail: CreateWallet = () => Promise.reject(DOWNLOAD())
    await boot(fail)
    expect((await boot(BOOTED)).state.status).toBe("ready")
    await boot(fail)
    await boot(fail)
    expect(reload).toHaveBeenCalledTimes(3)
  })

  it("fails without a reload when the tab cannot count its reloads", async () => {
    refused = "get"
    expect((await boot(() => Promise.reject(DOWNLOAD()))).state.status).toBe("failed")
    expect(reload).not.toHaveBeenCalled()
  })

  it("is ready when the tab cannot clear its reload count", async () => {
    refused = "remove"
    expect((await boot(BOOTED)).state.status).toBe("ready")
  })

  it("names a node that did not answer, and never reloads for it", async () => {
    const transport = Object.assign(new Error("rpc"), {
      cause: { data: new Error("fetch failed") },
    })
    const { state } = await boot(() => Promise.reject(transport))
    const error = state.status === "failed" ? state.error : undefined
    expect(error).toMatchObject({ code: "node.unreachable" })
    expect((error as Error).cause).toBe(transport)
    expect(reload).not.toHaveBeenCalled()
  })

  it("stays pending, without a reload, when another tab took over while it booted", async () => {
    let fail!: (e: Error) => void
    const { built, revokeTab } = await page(() => new Promise((_, reject) => (fail = reject)))
    await vi.waitFor(() => expect(fail).toBeDefined())
    revokeTab()
    fail(DOWNLOAD())
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(built.get().status).toBe("pending")
    expect(reload).not.toHaveBeenCalled()
  })
})

describe("the page wallet's bb.js start", () => {
  async function bootOptions() {
    const create = vi.fn<CreateWallet>(BOOTED)
    await boot(create)
    return create.mock.calls[0]![2]
  }

  it("gives a desktop-mode iPad the iPhone settings", async () => {
    onMacUserAgent(5)
    expect(await bootOptions()).toMatchObject(IPHONE_BB_SETTINGS)
  })

  it("gives a Mac none of them", async () => {
    onMacUserAgent(0)
    const options = await bootOptions()
    expect(options).not.toHaveProperty("memory")
    expect(options).not.toHaveProperty("srsSize")
  })
})
