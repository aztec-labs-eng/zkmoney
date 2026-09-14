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
  metadataSession: vi.fn(),
  runMetadata: vi.fn(),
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
  runMetadataMigration: h.runMetadata,
  metadataMigrationPhaseLabel: { awaitingMessages: "Waiting for your deposit and sponsorship" },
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
vi.mock("../src/features/migration/createWebMetadataMigration", () => ({
  createWebMetadataMigration: h.metadataSession,
  webMetadataMigrationKey: () => "migration-test",
}))
vi.mock("../src/features/provingGate", () => ({ runUserFlow: (run: () => unknown) => run() }))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({
  webStorage: { getItem: async () => null },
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
  hasResiduals: true,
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

describe("MigrationDetectionMount — metadata external funding", () => {
  it("shows the prepared address, exact fee and positive-deposit minimum after publication", async () => {
    withTokenService()
    const record = { plan: "signed-plan", phase: "awaitingMessages" }
    let publish = () => {}
    const controller = {
      load: async () => {},
      getSnapshot: () => record,
      subscribe: (listener: () => void) => {
        publish = listener
        return () => {}
      },
    }
    h.metadataSession.mockResolvedValue({
      controller,
      service: {
        needsMigration: async () => true,
        funding: async () => ({
          address: "0x" + "12".repeat(20),
          token: "0x" + "34".repeat(20),
          fee: 500_000_000_000_000_000n,
          minimumAmount: 500_000_000_000_000_001n,
          symbol: "DAI",
          decimals: 18,
          external: true,
        }),
      },
    })
    h.runMetadata.mockImplementation(async (_controller, { onProgress }) => {
      publish()
      await onProgress()
      return record
    })
    h.probe.mockResolvedValue({
      current: { ...incomplete.tuple, updateMetadataSIPAImplementation: "0x" + "56".repeat(20) },
      historic: [],
      residuals: [],
      pendingWithdrawals: 0,
    })
    await render()
    expect(h.runMetadata).not.toHaveBeenCalled()
    await act(async () => {
      ;[...container.querySelectorAll("button")]
        .find((button) => button.textContent === "Migrate")!
        .click()
    })
    expect(container.textContent).toContain("0.500000000000000001 DAI")
    expect(container.textContent).toContain("settlement fee is 0.5 DAI")
    expect(container.textContent).toContain("0x" + "12".repeat(20))
    expect(container.textContent).toContain("0x" + "34".repeat(20))
    expect(h.runMetadata).toHaveBeenCalledTimes(1)
  })
})

describe("MigrationDetectionMount — metadata resume", () => {
  it("starts only on consent, ignores duplicate clicks and exposes a resumable service error", async () => {
    withTokenService()
    let snapshot = {
      plan: "signed-plan",
      phase: "awaitingMessages",
      error: undefined as string | undefined,
    }
    let publish = () => {}
    let finish!: () => void
    const controller = {
      load: async () => {},
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void) => {
        publish = listener
        return () => {}
      },
    }
    h.metadataSession.mockResolvedValue({
      controller,
      service: { needsMigration: async () => true },
    })
    h.runMetadata.mockImplementation(
      () =>
        new Promise((resolve) => {
          publish()
          finish = () => {
            snapshot = {
              ...snapshot,
              phase: "needsAttention",
              error: "Destination registry changed",
            }
            publish()
            resolve(snapshot)
          }
        }),
    )
    const current = {
      ...incomplete.tuple,
      updateMetadataSIPAImplementation: "0x" + "56".repeat(20),
    }
    h.probe.mockResolvedValue({ current, historic: [], residuals: [], pendingWithdrawals: 0 })
    await render()
    expect(h.runMetadata).not.toHaveBeenCalled()
    const button = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Migrate",
    )!
    await act(async () => {
      button.click()
      button.click()
    })
    expect(h.runMetadata).toHaveBeenCalledTimes(1)
    expect(h.runMetadata).toHaveBeenCalledWith(
      controller,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(button.disabled).toBe(true)
    expect(container.textContent).toContain("Waiting for your deposit and sponsorship")
    await act(async () => finish())
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Destination registry changed",
    )
    expect(button.disabled).toBe(false)
    expect(button.textContent).toBe("Continue migration")
    await act(async () => button.click())
    expect(h.runMetadata).toHaveBeenCalledTimes(2)
    await act(async () => finish())
  })
})

describe("MigrationDetectionMount — incomplete probe", () => {
  it("shows Retry and runs one probe for two immediate clicks", async () => {
    withTokenService()
    h.probe.mockResolvedValue({
      current: incomplete.tuple,
      residuals: [incomplete],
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
            resolve({ current: incomplete.tuple, residuals: [], pendingWithdrawals: 0 })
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
