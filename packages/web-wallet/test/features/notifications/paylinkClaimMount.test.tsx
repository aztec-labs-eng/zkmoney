import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  networkId: undefined as string | undefined,
  rebuildPaylinks: vi.fn(),
  reconcile: vi.fn(),
  fetchTokenInformation: vi.fn(),
  registeredAddress: vi.fn(),
}))

vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAztecContext: () => ({ obsidionWallet: {} }),
  useAccountContext: () => ({
    obsidionAccount: { getAddress: () => ({ toString: () => "0xaccount" }) },
    getSecretKey: async () => "0xsecret",
  }),
  useAssetContext: () => ({ tokenService: { fetchTokenInformation: h.fetchTokenInformation } }),
  useContractServiceContext: () => ({ contractService: {} }),
  getActiveNetworkId: () => h.networkId,
  rebuildPaylinks: h.rebuildPaylinks,
  createTransferEventSource: () => ({}),
  bootPriority: { whenReady: async () => {} },
  checkSpentViaPaylinkService: () => async () => new Map(),
  PaylinkClaimReconciler: class {
    reconcile = h.reconcile
    reconcileTxHash = async () => {}
  },
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  PaylinkService: class {},
}))
vi.mock("../../../src/config/env", () => ({ getConfig: () => ({ nodeEndpointDigest: "digest" }) }))
vi.mock("../../../src/features/backupPasskey/previousAccountWatcher", () => ({
  getPreviousAccountWatcher: () => ({ registeredAddress: h.registeredAddress }),
}))

const { PaylinkClaimMount } = await import("../../../src/features/notifications/PaylinkClaimMount")
const { activeAccount, closeSession, openSession } = await import("../../../src/platform/session")
beforeEach(() => void openSession(activeAccount()))
afterEach(closeSession)
const { markPaylinksRescanned, markPreviousAccountFiled, rescanPaylinks, usePaylinksRescanned } =
  await import("../../../src/features/paylink/paylinkRescanState")

const NETWORK_ID = `0x${"a".repeat(40)}`

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.clearAllMocks()
  markPaylinksRescanned("0xother", true)
  h.networkId = undefined
  h.fetchTokenInformation.mockResolvedValue({ address: "0xtoken", symbol: "DAI", decimals: 18 })
  h.rebuildPaylinks.mockResolvedValue({ created: [], complete: true })
  h.registeredAddress.mockResolvedValue(undefined)
  h.reconcile.mockResolvedValue(undefined)
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

/** Mount and wait for the first pass: the sweep runs once the rescan has settled. */
async function mount() {
  await act(async () => {
    root.render(<PaylinkClaimMount />)
  })
  await vi.waitFor(() => expect(h.reconcile).toHaveBeenCalled())
}

describe("PaylinkClaimMount", () => {
  it("rebuilds sent paylinks under the active network id", async () => {
    h.networkId = NETWORK_ID
    const warn = vi.spyOn(console, "warn")
    await mount()

    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
    expect(h.rebuildPaylinks).toHaveBeenCalledTimes(1)
    expect(h.rebuildPaylinks.mock.calls[0][0]).toMatchObject({
      networkId: NETWORK_ID,
      endpointScope: "digest",
    })
  })

  it("marks the account's links rebuilt only after a pass that read every one", async () => {
    h.networkId = NETWORK_ID
    let rescanned: boolean | undefined
    function Probe() {
      rescanned = usePaylinksRescanned("0xACCOUNT")
      return null
    }
    h.rebuildPaylinks.mockResolvedValue({ created: [], complete: false })
    await act(async () => {
      root.render(
        <>
          <PaylinkClaimMount />
          <Probe />
        </>,
      )
    })
    await vi.waitFor(() => expect(h.reconcile).toHaveBeenCalled())
    expect(rescanned).toBe(false)

    h.rebuildPaylinks.mockResolvedValue({ created: [], complete: true })
    await act(async () => document.dispatchEvent(new Event("visibilitychange")))
    await vi.waitFor(() => expect(rescanned).toBe(true))

    // A pass that throws is no complete read either.
    h.rebuildPaylinks.mockRejectedValue(new Error("node down"))
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    await act(async () => rescanPaylinks())
    await vi.waitFor(() => expect(rescanned).toBe(false))
    expect(h.rebuildPaylinks).toHaveBeenCalledTimes(3)
    warn.mockRestore()
  })

  it("rebuilds a rotated wallet's previous account's links too, whose failure spares the account's", async () => {
    h.networkId = NETWORK_ID
    h.registeredAddress.mockResolvedValue("0xprevious")
    h.rebuildPaylinks.mockImplementation(async ({ accountAddress }: { accountAddress: string }) => {
      if (accountAddress === "0xprevious") throw new Error("node down")
      return { created: [], complete: true }
    })
    let rescanned: boolean | undefined
    function Probe() {
      rescanned = usePaylinksRescanned("0xACCOUNT")
      return null
    }
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    await act(async () => {
      root.render(
        <>
          <PaylinkClaimMount />
          <Probe />
        </>,
      )
    })
    await vi.waitFor(() => expect(h.reconcile).toHaveBeenCalled())

    expect(h.rebuildPaylinks.mock.calls.map(([deps]) => deps.accountAddress)).toEqual([
      "0xaccount",
      "0xprevious",
    ])
    expect(rescanned).toBe(true)
    warn.mockRestore()
  })

  it("reads the previous account's links until a pass reads them all, then after its scan files", async () => {
    h.networkId = NETWORK_ID
    h.registeredAddress.mockResolvedValue("0xprevious")
    let all = false
    h.rebuildPaylinks.mockImplementation(
      async ({ accountAddress }: { accountAddress: string }) => ({
        created: [],
        complete: accountAddress !== "0xprevious" || all,
      }),
    )
    const previousPasses = () =>
      h.rebuildPaylinks.mock.calls.filter(([deps]) => deps.accountAddress === "0xprevious").length
    const pass = async (n: number) => {
      await act(async () => rescanPaylinks())
      await vi.waitFor(() => expect(h.reconcile).toHaveBeenCalledTimes(n))
    }
    await mount()
    expect(previousPasses()).toBe(1)

    all = true
    await pass(2)
    expect(previousPasses()).toBe(2)
    await pass(3)
    expect(previousPasses()).toBe(2)

    markPreviousAccountFiled()
    await pass(4)
    expect(previousPasses()).toBe(3)
    expect(
      h.rebuildPaylinks.mock.calls.filter(([deps]) => deps.accountAddress === "0xaccount"),
    ).toHaveLength(4)
  })

  it("skips the rebuild, and says so, while no network id is pinned", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    await mount()

    expect(h.rebuildPaylinks).not.toHaveBeenCalled()
    expect(h.fetchTokenInformation).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("no active network id"))
    warn.mockRestore()
  })
})
