import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  initializePXE: vi.fn(async () => {}),
  createPxeStore: vi.fn(async () => ({ close: vi.fn(async () => {}) })),
  showReportableError: vi.fn(),
  network: { name: "sandbox" },
}))

vi.mock("@obsidion/front-core", () => ({
  useAztecContext: () => ({ currentNetwork: h.network, initializePXE: h.initializePXE }),
}))
vi.mock("../src/platform/storage/createPxeStore", () => ({ createPxeStore: h.createPxeStore }))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ proverEnabled: false }) }))
vi.mock("../src/errors/errorModal", () => ({
  showErrorModal: vi.fn(),
  showReportableError: h.showReportableError,
}))
vi.mock("../src/lib/analytics", () => ({
  fireEvent: vi.fn(),
  failureCode: () => "x",
  lapTimer: () => () => 0,
}))
vi.mock("../src/dev/demoFlag", () => ({ isDemoMode: () => false }))

import { activeRollup } from "../src/platform/storage/rollupStorage"

type PxeBootModule = typeof import("../src/ui/PxeBoot")

function nodeOn(rollupVersion: number | string) {
  return {
    getNodeInfo: vi.fn(async () => ({
      rollupVersion,
      l1ContractAddresses: { rollupAddress: { toString: () => "0xrollup" } },
    })),
  }
}

let container: HTMLDivElement
let seen: ReturnType<PxeBootModule["usePxeBoot"]>

/** A fresh module per boot: the boot runs once per page, and each test is a page. */
async function boot(node: ReturnType<typeof nodeOn>) {
  vi.resetModules()
  const { PxeBootProvider, usePxeBoot } = await import("../src/ui/PxeBoot")
  const { act } = await import("react")
  const { createRoot } = await import("react-dom/client")
  function Probe() {
    seen = usePxeBoot()
    return null
  }
  const root = createRoot(container)
  await act(async () => {
    root.render(
      <PxeBootProvider node={node as never}>
        <Probe />
      </PxeBootProvider>,
    )
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
  return { unmount: () => act(() => root.unmount()) }
}

beforeEach(() => {
  container = document.createElement("div")
  vi.clearAllMocks()
})

afterEach(() => {
  container.remove()
})

describe("PXE boot against the profile's rollup", () => {
  it("opens the store under the node's rollup address when the rollups match", async () => {
    const root = await boot(nodeOn(Number(activeRollup())))
    expect(h.createPxeStore).toHaveBeenCalledWith("0xrollup")
    expect(h.initializePXE).toHaveBeenCalled()
    expect(seen.bootStatus).toBe("ready")
    await root.unmount()
  })

  it("refuses a node on another rollup before any store opens", async () => {
    const root = await boot(nodeOn(`${activeRollup()}9`))
    expect(h.createPxeStore).not.toHaveBeenCalled()
    expect(seen.bootStatus).toBe("error")
    expect(seen.bootError).toContain(`rollup ${activeRollup()}9`)
    expect(seen.bootError).toContain(`rollup ${activeRollup()}.`)
    expect(h.showReportableError.mock.calls[0][0]).toMatchObject({ name: "RollupMismatchError" })
    await root.unmount()
  })
})
