/**
 * A v5 account reloads while its upgrade's funds are still arriving on v6, and v5's manifest does
 * not load. The probe, upgrade lock, action gate and saved-run reading are real; the chain, the
 * manifests and the run's sends are faked at their boundaries.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const V6 = "0x" + "66".repeat(20)
const V5 = "0x" + "55".repeat(20)
const ACCOUNT = "0xabc"

const h = vi.hoisted(() => ({
  loadV5: vi.fn(),
  runMetadata: vi.fn(),
  tokenService: {} as unknown,
  aztec: { obsidionWallet: {} },
  account: {
    obsidionAccount: {
      getAddress: () => ({ toString: () => "0xabc" }),
      makeDepositSpendMetadataResolver: async () => async () => ({}),
    },
  },
  contracts: { contractService: {} },
}))
const notes = vi.hoisted(() => ({
  store: undefined as unknown as import("@obsidion/front-core").AppNotificationStore,
}))

vi.mock("@obsidion/front-core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@obsidion/front-core")>()
  const memory = new Map<string, string>()
  notes.store = new real.AppNotificationStore({
    getItem: async (k: string) => memory.get(k) ?? null,
    setItem: async (k: string, v: string) => void memory.set(k, v),
    removeItem: async (k: string) => void memory.delete(k),
    clear: async () => memory.clear(),
  } as never)
  return {
    ...real,
    useAztecContext: () => h.aztec,
    useAccountContext: () => h.account,
    useAssetContext: () => ({ tokenService: h.tokenService, loadAssets: async () => {} }),
    useBalance: () => ({ walletBalance: "65.22", balanceKnown: true }),
    useSavingsPosition: () => ({ position: null }),
    useContractServiceContext: () => h.contracts,
    bootPriority: { whenReady: async () => {} },
    checkSpentViaPaylinkService: () => async () => new Map(),
    AppNotificationStore: { get: () => notes.store },
    runMetadataMigration: h.runMetadata,
    // v5's manifest is another generation's: it loads through its own pin.
    loadOxideManifestTuple: h.loadV5,
  }
})
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
  DestructiveActionButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
  TopNavIconButton: () => null,
  Icon: () => null,
  GradientSpinner: () => null,
  ProgressSpinner: () => null,
  Shimmer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ConfirmationSheetDetailRow: () => null,
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  PaylinkService: class {},
  IntraRollupMigrationService: {
    // As the SDK's: a source of another generation comes only from that generation's manifest.
    detectHistoricDeployments: async (args: {
      otherSources?: { portal: string; plainWithdrawalExecutor?: string }[]
      sourcePortals?: ReadonlySet<string>
    }) => {
      const historic = (args.otherSources ?? []).filter(
        (t) => t.plainWithdrawalExecutor && args.sourcePortals?.has(t.portal.toLowerCase()),
      )
      return {
        current: v6,
        historic,
        destinations: new Map(historic.map((t) => [t.portal.toLowerCase(), v6])),
      }
    },
  },
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({
    network: "mainnet",
    oxideProfile: { portal: V6, manifestUrl: "https://manifest/v6" },
    sourceRollups: [{ manifestUrl: "https://manifest/v5", pins: [{ portal: V5 }] }],
    sourceRollupNodes: new Map([[V5, "https://v5-node"]]),
  }),
  fetchLiveProfilePortal: async () => V6.toLowerCase(),
}))
vi.mock("../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/oxideTuple")>()),
  l1MulticallClient: () => ({ getBlockNumber: async () => 1n }),
  l1PublicClient: () => ({}),
}))
vi.mock("../src/features/migration/historicTokenContext", () => ({
  isReadableSource: async () => true,
  sourceChain: async () => ({ kind: "pxe" }),
}))
// The upgrade's funds left v5: nothing is left there.
vi.mock("../src/features/migration/historicResiduals", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/migration/historicResiduals")>()),
  probeHistoricResiduals: async () => [],
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: async () => "0x01" }),
}))
vi.mock("../src/platform/storage/activeStorage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/platform/storage/activeStorage")>()),
  getActiveStorageId: () => "acct",
}))
vi.mock("../src/features/paylink/chainTime", () => ({ latestChainSeconds: async () => 1234 }))
vi.mock("../src/features/savings/savingsGateway", () => ({
  getSavingsTuple: async () => undefined,
}))
vi.mock("../src/features/migration/createWebMetadataMigration", () => {
  const session = async ({ historic }: { historic: { portal: string } }) => ({
    holdings: async () => true,
    controller: {
      historic,
      load: async () => {},
      getSnapshot: () => null,
      subscribe: () => () => {},
    },
    service: { needsMigration: async () => false, consentApprovals: async () => 0 },
  })
  return {
    // As the real key.
    webMetadataMigrationKey: (
      current: { portal: string },
      historic: { portal: string },
      account: { getAddress: () => unknown },
    ) =>
      `metadata-migration/${current.portal.toLowerCase()}/${historic.portal.toLowerCase()}/${account.getAddress()}`,
    createWebMetadataMigration: session,
    createWebMetadataMigrationQuietly: session,
    webAccountRecordStale: async () => false,
  }
})
vi.mock("../src/features/cutover/networkReady", () => ({ useNetworkReady: () => true }))
vi.mock("../src/features/onboarding/sponsoredRailReadiness", () => ({
  useSponsoredRailPending: () => false,
  useSponsoredRailReadFailed: () => false,
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
const { webStorage } = await import("../src/platform/storage/WebStorageAdapter")
const { walletStorage } = await import("../src/platform/storage/walletStorage")
const { MigrationDetectionMount } = await import(
  "../src/features/migration/MigrationDetectionMount"
)
const { openMigrationDialog, useUpgradeStatus } = await import(
  "../src/features/migration/migrationDialog"
)
const { acquireUpgradeLock, upgradeLock } = await import("../src/features/migration/upgradeLock")
const { useActionGuard } = await import("../src/features/actionGate")
const { FREEZE_POLL_MS } = await import("../src/features/migration/freezeWatch")
const { ASSET_TUPLE_TIMEOUT_MS } = await import("../src/config/oxideTuple")
const tuple = (portal: string) => ({
  portal,
  l2Token: "0x" + "0c".repeat(32),
  rollupVersion: portal === V5 ? "5" : "6",
  accountMetadataRegistry: "0x" + "56".repeat(20),
  plainWithdrawalExecutor: "0x" + "77".repeat(20),
})
const v6 = tuple(V6)
const v5 = tuple(V5)
const runKey = `metadata-migration/${V6.toLowerCase()}/${V5.toLowerCase()}/${ACCOUNT}`

let root: Root
let container: HTMLDivElement
let state = ""
let sent = false
function Wallet() {
  state = useUpgradeStatus().state
  const guard = useActionGuard()
  return <button onClick={() => guard("send", () => (sent = true))}>Send</button>
}

const text = () => document.body.textContent ?? ""
const button = (label: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === label)
const settle = (ms = 100) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
async function press(label: string) {
  await act(async () => button(label)!.click())
}

beforeEach(async () => {
  vi.useFakeTimers()
  sent = false
  sessionStorage.setItem("zkm:upgrade-choose-shown", "1")
  walletStorage.setItem(
    "webwallet.identity",
    JSON.stringify({ address: ACCOUNT, handle: "ada", claimedAt: 0 }),
  )
  // The upgrade sent v5's funds, and its run waits for them on v6.
  await acquireUpgradeLock(ACCOUNT, 65n * 10n ** 18n)
  await webStorage.setItem("metadata-migration/runs", JSON.stringify([runKey]))
  await webStorage.setItem(runKey, JSON.stringify({ id: "run", phase: "arriving", plan: "x" }))
  h.runMetadata.mockImplementation(
    (_c: unknown, opts: { signal: AbortSignal }) =>
      new Promise((resolve) => opts.signal.addEventListener("abort", () => resolve(null))),
  )
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  act(() => root.unmount())
  container.remove()
  walletStorage.removeItem(`webwallet.upgradeLock/${ACCOUNT}`)
  walletStorage.removeItem("webwallet.identity")
  await webStorage.removeItem("metadata-migration/runs")
  await webStorage.removeItem(runKey)
  vi.useRealTimers()
})

async function reload() {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <MigrationDetectionMount />
          <Wallet />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  })
}

describe("a reload while an upgrade's funds arrive, with v5's manifest unread", () => {
  it("never says nothing is left, and follows the run once v5's manifest loads", async () => {
    h.loadV5.mockImplementationOnce(() => new Promise(() => {}))
    h.loadV5.mockResolvedValue(v5)
    await reload()
    await settle(ASSET_TUPLE_TIMEOUT_MS)

    // Send waits for the check: it neither goes through nor says the account has nothing to move.
    await press("Send")
    expect(sent).toBe(false)
    expect(text()).toContain("Checking whether your account needs to upgrade first.")
    await press("Close")
    // The bell's "Your upgrade needs you" opens the dialog with no reason.
    await act(async () => openMigrationDialog())
    expect(text()).not.toContain("Nothing is left on an old version.")
    await press("Close")
    expect(upgradeLock(ACCOUNT).state).toBe("held")

    await settle(FREEZE_POLL_MS)
    expect(state).toBe("running")
    expect(document.querySelector('[data-testid="cutover-upgrading"]')?.textContent).toContain(
      "85%",
    )
  })
})
