import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { HistoricResidualSummary } from "../src/features/migration/historicResiduals"

const h = vi.hoisted(() => ({
  probe: vi.fn(),
  aztec: { obsidionWallet: {} },
  account: { obsidionAccount: {} },
  asset: { tokenService: {}, loadAssets: async () => {} },
  contracts: { contractService: {} },
}))

vi.mock("@obsidion/front-core", () => ({
  useAztecContext: () => h.aztec,
  useAccountContext: () => h.account,
  useAssetContext: () => h.asset,
  useContractServiceContext: () => h.contracts,
  checkSpentViaPaylinkService: () => async () => new Map(),
}))
vi.mock("@obsidion/sdk", () => ({
  PaylinkService: class {},
  IntraRollupMigrationError: class extends Error {},
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/features/migration/probeAccountResiduals", () => ({
  probeAccountResiduals: h.probe,
}))
vi.mock("../src/features/migration/runIntraRollupMigration", () => ({
  runIntraRollupMigration: vi.fn(),
}))

const { MigrationDetectionMount } = await import(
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

beforeEach(() => {
  vi.clearAllMocks()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const retryButton = () =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === "Retry")

describe("MigrationDetectionMount — incomplete probe", () => {
  it("shows Retry and runs one probe for two immediate clicks", async () => {
    h.probe.mockResolvedValue({
      current: incomplete.tuple,
      residuals: [incomplete],
      pendingWithdrawals: 0,
    })
    await act(async () => root.render(<MigrationDetectionMount />))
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
