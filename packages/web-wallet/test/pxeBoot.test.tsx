/** A tab publishes its PXE boot's outcome, and reports a failure, only while it is the active tab. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { AztecSQLiteOPFSStore } from "@aztec/kv-store/sqlite-opfs"
import type { PxeBootTarget } from "../src/ui/PxeBoot"
import { resetModulesAsActiveTab } from "./support/activeTab"

const h = vi.hoisted(() => ({
  initializePXE: vi.fn(),
  showReportableError: vi.fn(),
  fireEvent: vi.fn(),
  reloadPage: vi.fn(),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAztecContext: () => ({ currentNetwork: "sandbox", initializePXE: h.initializePXE }),
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: h.showReportableError }))
vi.mock("../src/lib/analytics", () => ({ fireEvent: h.fireEvent }))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ proverEnabled: false }) }))
vi.mock("../src/platform/storage/walletStorage", () => ({ reloadPage: h.reloadPage }))

function deferred() {
  let resolve!: () => void
  let reject!: (e: Error) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const IDENTITY = {
  l1ChainId: 31337,
  rollupVersion: "1",
  rollupAddress: "0x" + "a".repeat(40),
  inboxAddress: "0x" + "b".repeat(40),
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  h.initializePXE.mockReset()
  h.showReportableError.mockReset()
  h.fireEvent.mockReset()
  h.reloadPage.mockReset()
  sessionStorage.clear()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)))

/** Each mount is a new page: the boot runs once per page. */
async function mount(
  pxeBoot: PxeBootTarget = {
    kind: "pxe",
    store: {} as AztecSQLiteOPFSStore,
    identity: IDENTITY,
    bootStartedAt: 0,
    attempts: 1,
  },
) {
  await resetModulesAsActiveTab()
  const { PxeBootProvider, usePxeBoot } = await import("../src/ui/PxeBoot")
  const { revokeTab } = await import("../src/platform/storage/activeTab")
  function Status() {
    return <span>{usePxeBoot().bootStatus}</span>
  }
  await act(async () => {
    root.render(
      <PxeBootProvider node={{} as AztecNode} pxeBoot={pxeBoot}>
        <Status />
      </PxeBootProvider>,
    )
  })
  return { revokeTab, status: () => container.textContent }
}

describe("PxeBootProvider", () => {
  it("publishes ready once the PXE boots on the identity the gate checked", async () => {
    h.initializePXE.mockResolvedValue(undefined)
    const page = await mount()
    await flush()
    expect(page.status()).toBe("ready")
    expect(h.initializePXE).toHaveBeenCalledWith(
      expect.objectContaining({ chainIdentity: IDENTITY }),
    )
  })

  it("publishes and reports a boot that fails while this tab is active", async () => {
    const error = new Error("boot failed")
    h.initializePXE.mockRejectedValue(error)
    const page = await mount()
    await flush()
    expect(page.status()).toBe("error")
    expect(h.showReportableError).toHaveBeenCalledWith(error, "pxe:boot", expect.anything())
    expect(h.fireEvent).toHaveBeenCalledWith(
      "pxe_boot_failed",
      expect.objectContaining({ code: "other" }),
    )
  })

  it("publishes ready in demo mode without booting a PXE", async () => {
    const page = await mount({ kind: "demo" })
    await flush()
    expect(page.status()).toBe("ready")
    expect(h.initializePXE).not.toHaveBeenCalled()
  })

  it.each(["boots", "fails"])(
    "stays booting when another tab takes over while the PXE %s",
    async (outcome) => {
      const boot = deferred()
      h.initializePXE.mockReturnValue(boot.promise)
      const page = await mount()
      page.revokeTab()
      if (outcome === "boots") boot.resolve()
      else boot.reject(new Error("store closed"))
      await flush()
      expect(page.status()).toBe("booting")
      expect(h.showReportableError).not.toHaveBeenCalled()
      expect(h.fireEvent).not.toHaveBeenCalledWith("pxe_boot_failed", expect.anything())
    },
  )

  it("reloads the page twice, then reports the third failure", async () => {
    const failed = new TypeError(
      "Failed to fetch dynamically imported module: /barretenberg-threads.js",
    )
    const error = new AggregateError([
      new AggregateError([failed, failed]),
      new AggregateError([failed]),
    ])
    h.initializePXE.mockRejectedValue(error)
    for (const reloads of [1, 2]) {
      const page = await mount()
      await flush()
      expect(page.status()).toBe("booting")
      expect(h.reloadPage).toHaveBeenCalledTimes(reloads)
    }
    expect(h.fireEvent).not.toHaveBeenCalledWith("pxe_boot_failed", expect.anything())

    const page = await mount()
    await flush()
    expect(page.status()).toBe("error")
    expect(h.reloadPage).toHaveBeenCalledTimes(2)
    expect(h.showReportableError).toHaveBeenCalledOnce()
    expect(h.showReportableError).toHaveBeenCalledWith(error, "pxe:boot", expect.anything())
  })

  it("gives a boot after a successful one its own two reloads", async () => {
    const safari = new TypeError("Importing a module script failed.")
    h.initializePXE.mockRejectedValueOnce(safari).mockResolvedValueOnce(undefined)
    h.initializePXE.mockRejectedValue(safari)
    for (let page = 0; page < 4; page++) {
      await mount()
      await flush()
    }
    expect(h.reloadPage).toHaveBeenCalledTimes(3)
    expect(h.showReportableError).not.toHaveBeenCalled()
  })

  it.each([
    ["getItem", "error"],
    ["setItem", "error"],
    ["removeItem", "ready"],
  ] as const)(
    "publishes %s-failing session storage as %s, with no reload",
    async (method, status) => {
      const denied = vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new DOMException("denied", "SecurityError")
      })
      if (status === "ready") h.initializePXE.mockResolvedValue(undefined)
      else
        h.initializePXE.mockRejectedValue(
          new TypeError("error loading dynamically imported module: /a"),
        )
      const page = await mount()
      await flush()
      denied.mockRestore()
      expect(page.status()).toBe(status)
      expect(h.reloadPage).not.toHaveBeenCalled()
    },
  )
})
