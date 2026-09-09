import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { HistoricResidualSummary } from "../src/features/migration/historicResiduals"

const BOOTED_PORTAL = "0x" + "AA".repeat(20)

const h = vi.hoisted(() => ({
  probe: vi.fn(),
  reconcile: vi.fn(),
  live: vi.fn(),
  aztec: { obsidionWallet: {} },
  account: { obsidionAccount: {} },
  asset: { current: { tokenService: undefined as unknown, loadAssets: async () => {} } },
  contracts: { contractService: {} },
}))

vi.mock("@obsidion/front-core", () => ({
  useAztecContext: () => h.aztec,
  useAccountContext: () => h.account,
  useAssetContext: () => h.asset.current,
  useContractServiceContext: () => h.contracts,
  checkSpentViaPaylinkService: () => async () => new Map(),
}))
vi.mock("@obsidion/sdk", () => ({
  PaylinkService: class {},
  IntraRollupMigrationError: class extends Error {},
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ oxideProfile: { portal: "0x" + "AA".repeat(20) } }),
  fetchLiveProfilePortal: h.live,
}))
vi.mock("../src/features/migration/probeAccountResiduals", () => ({
  probeAccountResiduals: h.probe,
  reconcilePendingPaylinks: h.reconcile,
}))
vi.mock("../src/features/migration/runIntraRollupMigration", () => ({
  runIntraRollupMigration: vi.fn(),
}))

const { MigrationDetectionMount, PROFILE_REPOINT_POLL_MS } = await import(
  "../src/features/migration/MigrationDetectionMount"
)

const incomplete: HistoricResidualSummary = {
  tuple: { portal: "0x" + "01".repeat(20), l2Token: "0x" + "01".repeat(32) } as never,
  balance: 0n,
  sweptDeposits: 0,
  inTransitDeposits: 0,
  paylinkEscrows: 0,
  lockedPaylinks: [],
  paylinkCandidates: [],
  incomplete: true,
  unsupported: false,
  hasResiduals: true,
}

const UNSUPPORTED_PORTAL = "0x" + "02".repeat(20)
const unsupportedEntry: HistoricResidualSummary = {
  ...incomplete,
  tuple: { portal: UNSUPPORTED_PORTAL, l2Token: "0x" + "02".repeat(32) } as never,
  incomplete: false,
  unsupported: true,
  unsupportedReason: "no-declaration",
  hasResiduals: false,
}

let container: HTMLDivElement
let root: Root
let client: QueryClient

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  h.probe.mockResolvedValue(null)
  h.reconcile.mockResolvedValue(undefined)
  h.live.mockResolvedValue(BOOTED_PORTAL.toLowerCase())
  h.asset.current = { tokenService: undefined, loadAssets: async () => {} }
  client = new QueryClient()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  client.clear()
  container.remove()
  vi.useRealTimers()
})

async function render() {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MigrationDetectionMount />
      </QueryClientProvider>,
    )
  })
}

async function poll() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PROFILE_REPOINT_POLL_MS)
    await vi.advanceTimersByTimeAsync(50)
  })
}

const repointModal = () => container.querySelector('[data-testid="migration-repoint-modal"]')

const withTokenService = () => {
  h.asset.current = { tokenService: {}, loadAssets: async () => {} }
}

const retryButton = () =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === "Retry")

describe("MigrationDetectionMount — incomplete probe", () => {
  it("shows Retry and runs one probe for two immediate clicks", async () => {
    withTokenService()
    h.probe.mockResolvedValue({
      current: incomplete.tuple,
      residuals: [incomplete],
      unsupported: [],
      pendingWithdrawals: 0,
    })
    await render()
    expect(container.textContent).toContain("deposit check failed")
    expect(h.probe).toHaveBeenCalledTimes(1)

    let finish!: () => void
    h.probe.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              current: incomplete.tuple,
              residuals: [],
              unsupported: [],
              pendingWithdrawals: 0,
            })
        }),
    )
    await act(async () => {
      retryButton()!.click()
    })
    expect(retryButton()!.disabled).toBe(true)
    await act(async () => {
      retryButton()!.click()
    })
    expect(h.probe).toHaveBeenCalledTimes(2)
    await act(async () => finish())
    expect(container.querySelector('[data-testid="migration-detected-modal"]')).toBeNull()
  })
})

describe("MigrationDetectionMount — one L1 scan per mount", () => {
  it("scans once without a spent check; reconciles at mount and again after the scan", async () => {
    withTokenService()
    await render()
    expect(h.probe).toHaveBeenCalledTimes(1)
    expect(h.probe.mock.calls[0]).toHaveLength(2)
    expect(h.reconcile).toHaveBeenCalledTimes(2)
    expect(h.reconcile.mock.calls.every(([, spent]) => typeof spent === "function")).toBe(true)
  })

  it("does not rescan when the token service resolves after mount; it reconciles with the spent check", async () => {
    await render()
    expect(h.probe).toHaveBeenCalledTimes(1)
    expect(h.reconcile).toHaveBeenCalledTimes(2)
    expect(h.reconcile.mock.calls.every(([, spent]) => spent === undefined)).toBe(true)
    withTokenService()
    await render()
    expect(h.probe).toHaveBeenCalledTimes(1)
    expect(h.reconcile).toHaveBeenCalledTimes(3)
    expect(h.reconcile.mock.calls[2]![1]).toBeTypeOf("function")
  })

  it("reconciles with the spent check again after a scan that was in flight when it arrived", async () => {
    let finishScan!: () => void
    h.probe.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishScan = () => resolve(null)
        }),
    )
    await render()
    expect(h.reconcile).toHaveBeenCalledTimes(1)
    withTokenService()
    await render()
    expect(h.reconcile).toHaveBeenCalledTimes(2)
    await act(async () => {
      finishScan()
    })
    expect(h.probe).toHaveBeenCalledTimes(1)
    expect(h.reconcile).toHaveBeenCalledTimes(3)
    expect(h.reconcile.mock.calls[2]![1]).toBeTypeOf("function")
  })

  it("does not advance the reconcile revision when a retry fails before recording", async () => {
    withTokenService()
    h.probe.mockResolvedValue({
      current: incomplete.tuple,
      residuals: [incomplete],
      unsupported: [],
      pendingWithdrawals: 0,
    })
    await render()
    expect(h.reconcile).toHaveBeenCalledTimes(2)
    h.probe.mockRejectedValue(new Error("node down"))
    await act(async () => {
      retryButton()!.click()
    })
    expect(h.reconcile).toHaveBeenCalledTimes(2)
  })
})

describe("MigrationDetectionMount — profile repoint", () => {
  it("does not poll at mount and shows nothing while the live portal matches, case aside", async () => {
    await render()
    expect(h.live).not.toHaveBeenCalled()
    await poll()
    await poll()
    expect(h.live).toHaveBeenCalledTimes(2)
    expect(repointModal()).toBeNull()
  })

  it("prompts to reload on the first successful poll that pins another portal", async () => {
    h.live.mockResolvedValueOnce(BOOTED_PORTAL).mockResolvedValue("0x" + "bb".repeat(20))
    await render()
    await poll()
    expect(repointModal()).toBeNull()
    await poll()
    expect(repointModal()?.textContent).toContain("Reload")
  })

  it("never prompts on a document the boot policy rejects, and prompts on the next good poll", async () => {
    h.live.mockRejectedValueOnce(new Error('identifies as "other"'))
    h.live.mockRejectedValueOnce(new Error('identifies as "other"'))
    h.live.mockResolvedValue("0x" + "bb".repeat(20))
    await render()
    await poll()
    await poll()
    expect(h.live).toHaveBeenCalledTimes(2)
    expect(repointModal()).toBeNull()
    await poll()
    expect(repointModal()?.textContent).toContain("Reload")
  })

  it("Later hides the prompt for the session", async () => {
    h.live.mockResolvedValue("0x" + "bb".repeat(20))
    await render()
    await poll()
    const later = [...container.querySelectorAll("button")].find((b) => b.textContent === "Later")
    await act(async () => {
      later!.click()
    })
    expect(repointModal()).toBeNull()
  })
})

describe("MigrationDetectionMount — unsupported deployments", () => {
  it("renders nothing when only unsupported deployments exist", async () => {
    withTokenService()
    h.probe.mockResolvedValue({
      current: incomplete.tuple,
      residuals: [],
      unsupported: [unsupportedEntry],
      pendingWithdrawals: 0,
    })
    await render()
    expect(container.querySelector('[data-testid="migration-detected-modal"]')).toBeNull()
    expect(container.querySelector('[data-testid="migration-unsupported"]')).toBeNull()
  })

  it("lists one update-the-app line per unsupported deployment beside a residual", async () => {
    withTokenService()
    h.probe.mockResolvedValue({
      current: incomplete.tuple,
      residuals: [{ ...incomplete, incomplete: false, balance: 1n }],
      unsupported: [unsupportedEntry],
      pendingWithdrawals: 0,
    })
    await render()
    const lines = container.querySelectorAll('[data-testid="migration-unsupported"]')
    expect(lines).toHaveLength(1)
    expect(lines[0]!.textContent).toContain("update the app")
    expect(lines[0]!.textContent).toContain(UNSUPPORTED_PORTAL.slice(0, 6))
    expect(retryButton()).toBeUndefined()
    expect([...container.querySelectorAll("button")].some((b) => b.textContent === "Migrate")).toBe(
      true,
    )
  })

  it("Retry re-probes only the deployment whose check failed, unsupported lines unchanged", async () => {
    withTokenService()
    h.probe.mockResolvedValue({
      current: incomplete.tuple,
      residuals: [incomplete],
      unsupported: [unsupportedEntry],
      pendingWithdrawals: 0,
    })
    await render()
    h.probe.mockResolvedValue({
      current: incomplete.tuple,
      residuals: [{ ...incomplete, incomplete: false, sweptDeposits: 1 }],
      unsupported: [],
      pendingWithdrawals: 0,
    })
    await act(async () => {
      retryButton()!.click()
    })
    const only = h.probe.mock.calls[1]![2] as (t: { portal: string }) => boolean
    expect(only(incomplete.tuple)).toBe(true)
    expect(only(unsupportedEntry.tuple)).toBe(false)
    expect(container.textContent).toContain("1 unclaimed deposit(s)")
    expect(container.textContent).not.toContain("deposit check failed")
    expect(container.querySelectorAll('[data-testid="migration-unsupported"]')).toHaveLength(1)
  })
})
