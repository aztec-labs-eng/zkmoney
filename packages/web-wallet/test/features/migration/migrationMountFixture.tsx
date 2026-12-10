import { WalletError } from "@obsidion/core/errors"
import React, { act } from "react"
import type { Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { afterAll, afterEach, beforeEach, vi } from "vitest"
import type { HistoricResidualSummary } from "@obsidion/wallet-features/flows/migration/historicResiduals"
import type { MigrationSourceQuote } from "@obsidion/sdk"
import type { BalanceStore, IdentityView, Store, WalletIdentity } from "@obsidion/front-core"
import { testAnalytics } from "../../support/analytics"
import { testDemo } from "../../support/demo"
import { pageRoot, testCore } from "../../support/page"

const BOOTED_PORTAL = "0x" + "AA".repeat(20)
const ACCOUNT = { getAddress: () => ({ toString: () => "0xabc" }) }

const h = vi.hoisted(() => ({
  networkReady: true,
  report: vi.fn(),
  probe: vi.fn(),
  reconcile: vi.fn(),
  /** The page's Reload check: whether the live profile or manifest moved on. */
  outOfDate: undefined as unknown as Store<{ status: "ready"; value: boolean; refreshing: false }>,
  /** The page's Later on the Reload prompt. */
  reloadLater: undefined as unknown as Store<boolean>,
  config: { oxideProfile: { portal: "0x" + "AA".repeat(20) } } as never,
  metadataSession: vi.fn(),
  runMetadata: vi.fn(),
  aztec: { obsidionWallet: {} },
  account: { obsidionAccount: {} as unknown },
  asset: { current: { tokenService: undefined as unknown, loadAssets: async () => {} } },
  contracts: { contractService: {} },
  railPending: undefined as boolean | undefined,
  railReadFailed: false,
  balance: { main: 0n, known: true },
  savings: { lines: [] as { position: { value: bigint; assetDecimals: number } }[] },
  registrations: [] as { l2Address: string }[],
  /** This browser's registration records don't read. */
  registrationsFailed: false,
  demo: false,
  tokenCreate: vi.fn(),
  featureListed: vi.fn(async () => false),
  recordState: vi.fn(),
  oldVersionsRead: vi.fn(),
  event: vi.fn(),
  /** A saved run's storage key by source portal; one key for every source when absent. */
  keyFor: undefined as undefined | ((portal: string) => string),
}))

/** The session's identity, which `enter` sets. */
const entered = vi.hoisted(() => ({ store: undefined as unknown as Store<IdentityView> }))
/** The session's balance store, on memory. */
const stored = vi.hoisted(() => ({ balances: undefined as unknown as BalanceStore }))
const enter = (value: WalletIdentity | null) =>
  entered.store.set({ value, loaded: true, failed: false })

// A real notification store on memory, so a dismiss and the next scan's report meet as they would.
// `store` reads an entry with its words; `upsert` sees every report the mount makes, worded.
type Row = { id: string; title: string; description: string; dismissedAt?: number }
const notes = vi.hoisted(() => ({
  store: undefined as unknown as {
    get(id: string): (Row & Record<string, unknown>) | null
    upsert(row: Row): void
    remove(id: string): void
    dismiss(id: string): void
  },
  bell: undefined as unknown as import("@obsidion/front-core").Notifications,
}))
vi.mock("../../../src/session/session", async (importOriginal) => {
  const { useOpenSession } = await importOriginal<typeof import("../../../src/session/session")>()
  const core = await import("@obsidion/front-core")
  const { notificationText } = await import(
    "@obsidion/wallet-features/flows/notifications/notificationText"
  )
  const bell = core.createNotifications({
    db: core.openDatabase(core.memoryBackend()),
    now: () => Date.now(),
  })
  // Watched, as the session's are, so its loaded records follow its writes.
  bell.state.subscribe(() => {})
  bell.events.subscribe(() => {})
  const sources = {
    rows: [],
    links: [],
    oldVersionWithdrawals: [],
    rotations: [],
    deposits: { records: [], loaded: true, failed: false },
    withdrawals: { records: [], hydrated: true },
    bridgeIns: { records: [], hydrated: true },
    upgrades: { items: [], recipients: new Set<string>(), loaded: true },
    moves: [],
    upgradePricing: { settled: true },
    processing: new Map(),
    registrations: [],
    requests: [],
    contactTags: new Set<string>(),
    operations: { ended: [], running: [], records: [] },
    loaded: true,
  }
  const get = (id: string) => {
    const entry = core
      .deriveNotifications(sources, bell.events.get(), Date.now())
      .find((e) => e.id === id)
    if (!entry) return null
    const dismissedAt = bell.state.get().get(id)?.dismissedAt
    return { ...entry, ...notificationText(entry), dismissedAt }
  }
  const { report, retract } = bell
  notes.store = {
    get,
    upsert: () => {},
    remove: (id) => void retract(id),
    dismiss(id) {
      void bell.observe([{ id }], [], Date.now(), true)
      void bell.dismiss([id])
    },
  }
  bell.report = async (event) => {
    await report(event)
    notes.store.upsert(get(event.id)!)
  }
  bell.retract = async (id) => notes.store.remove(id)
  notes.bell = bell
  // Stable, like the session's: effects follow it.
  const milestones = {
    after: async () => true,
    mark: (m: string) => void (m === "oldVersionsRead" && h.oldVersionsRead()),
    progress: () => {},
  }
  const { balancesOf } = await import("../../support/balances")
  // Stable, like the session's.
  const registrations = {
    view: {
      get: () => ({
        records: h.registrations,
        loaded: !h.registrationsFailed,
        failed: h.registrationsFailed,
      }),
      subscribe: () => () => {},
    },
  }
  entered.store = core.memoryStore<IdentityView>({ value: null, loaded: true, failed: false })
  const operations = core.createOperations({
    db: core.openDatabase(core.memoryBackend()),
    now: () => Date.now(),
  })
  stored.balances = core.createBalanceStore({
    db: core.openDatabase(core.memoryBackend()),
    now: () => Date.now(),
  })
  // No rotation moved the suite's account; watched, so its records load.
  const rotationMarks = core.createRotationMarks({ db: core.openDatabase(core.memoryBackend()) })
  rotationMarks.view.subscribe(() => {})
  // Stable, like the session's; the page's wallet, the account, the token and the balances are
  // read at each render.
  const session = {
    identity: entered.store,
    operations,
    page: {
      prover: core.createProver({ now: () => Date.now() }),
      now: () => Date.now(),
      config: h.config,
      demo: (await import("../../support/demo")).testDemo(),
      // Read at each render, so a test sets whether the network has proven a checkpoint.
      networkReady: {
        get: () => ({ status: "ready" as const, refreshing: false, value: h.networkReady }),
        subscribe: () => () => {},
      },
      platform: {
        passkey: { isCancelled: (await import("@obsidion/passkey-web")).isPasskeyCancelled },
        storage: (await import("../../../src/platform/storage/platformStorage")).platformStorage,
        errors: { report: h.report },
        telemetry: {
          event: h.event,
          firstInTab: (await import("../../support/analytics")).testAnalytics().firstInTab,
        },
        now: () => Date.now(),
      },
      pace: (await import("@obsidion/core/cadence")).createPace(),
      reloadLater: (h.reloadLater = core.memoryStore(false)),
      // Savings held at the portals sUSDS sources move into; one sUSDS is worth 1.2 DAI.
      chain: {
        outOfDate: (h.outOfDate = core.memoryStore({
          status: "ready" as const,
          value: false,
          refreshing: false as const,
        })),
        holdings: {
          read: async () => ({
            holdings: ["03", "05"].map((byte) => ({ held: { portal: "0x" + byte.repeat(20) } })),
            rejected: [],
          }),
        },
        holdingPrice: () => ({ read: async () => ({ sharePrice: 12n * 10n ** 17n }) }),
        l1Client: () => ({}),
      },
    },
    notifications: bell,
    milestones,
    get wallet() {
      return core.fixed("wallet", h.aztec.obsidionWallet)
    },
    get account() {
      return core.fixed("account", h.account.obsidionAccount)
    },
    get token() {
      return core.fixed("token", h.asset.current.tokenService)
    },
    contractService: core.fixed("contractService", h.contracts.contractService),
    get balances() {
      return balancesOf(h.balance)
    },
    balanceStore: stored.balances,
    rotationMarks,
    registrations,
    // The bug report sheet reads the usage data consent.
    device: core.memoryStore({ analyticsConsent: false }).readonly,
    savingsLine: { get: () => h.savings, subscribe: () => () => {} },
    // A Query entry: the views see it unread, and the boot choice reads it.
    metadataRecordState: () => ({
      get: () => core.UNREAD.get(),
      subscribe: (listener: () => void) => core.UNREAD.subscribe(listener),
      read: () => h.recordState(),
    }),
    // A transfer refresh the mount asks for lands in the test's `loadAssets`.
    refreshTransfers: () => h.asset.current.loadAssets(),
  }
  return { useOpenSession, useSession: () => session }
})
vi.mock("@obsidion/front-core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@obsidion/front-core")>()
  return {
    ...real,
    checkSpentViaPaylinkService: () => async () => new Map(),
    runMetadataMigration: h.runMetadata,
  }
})
// The DS drags in liquid-glass optics jsdom can't render; these tests are about the sheet's content.
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  PrimaryGradientButton: ({
    title,
    isDisabled,
    onClick,
    testId,
  }: {
    title: string
    isDisabled?: boolean
    onClick?: () => void
    testId?: string
  }) => (
    <button disabled={isDisabled} onClick={onClick} data-testid={testId}>
      {title}
    </button>
  ),
  DestructiveActionButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
  TopNavIconButton: () => null,
  Icon: () => null,
  GlassRowCard: () => null,
  SettingsRow: () => null,
  GradientToggle: () => null,
  GradientSpinner: () => null,
  ProgressSpinner: () => null,
  Shimmer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SkeletonBlock: () => <div aria-hidden />,
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div>
      {label} {value}
    </div>
  ),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  PaylinkService: class {},
  TokenService: { create: h.tokenCreate },
}))
vi.mock("../../../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/config/oxideTuple")>()),
  l1PublicClient: () => ({}),
}))
vi.mock("../../../../wallet-features/src/flows/migration/probeAccountResiduals", () => ({
  probeAccountResiduals: h.probe,
  reconcilePendingPaylinks: h.reconcile,
  migrationFeatureListed: h.featureListed,
}))
vi.mock("../../../../wallet-features/src/flows/migration/createWebMetadataMigration", () => {
  const create = async (...args: unknown[]) => ({
    holdings: async () => true,
    ...(await h.metadataSession(...args)),
  })
  return {
    createWebMetadataMigration: create,
    // As the real one: a manifest that can't be read is read again, with each failure reported.
    createWebMetadataMigrationQuietly: async (
      params: unknown,
      signal: AbortSignal,
      _retryMs?: number,
      onUnavailable?: () => void,
    ) => {
      for (;;) {
        try {
          return await create(params)
        } catch (error) {
          if (!(error instanceof WalletError && error.code === "config.unread") || signal.aborted)
            throw error
          onUnavailable?.()
          await new Promise((resolve) => setTimeout(resolve, 60_000))
        }
      }
    },
    webMetadataMigrationKey: (current: { portal: string }, historic: { portal: string }) =>
      h.keyFor?.(historic.portal) ??
      (historic.portal.toLowerCase() === current.portal.toLowerCase()
        ? "migration-registration"
        : "migration-test"),
  }
})
vi.mock("../../../../wallet-features/src/flows/registration/useSponsoredRailPending", () => ({
  useSponsoredRailPending: () => h.railPending,
  useSponsoredRailReadFailed: () => h.railReadFailed,
}))
const freeze = vi.hoisted(() => ({ onFrozen: () => {} }))
vi.mock("../../../../wallet-features/src/flows/migration/freezeWatch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@obsidion/wallet-features/flows/migration/freezeWatch")
  >()),
  watchForFreeze: (_config: unknown, _tuples: unknown, onFrozen: () => void) => {
    freeze.onFrozen = onFrozen
    return () => {}
  },
}))

const { walletStorage } = await import("../../../src/platform/storage/walletStorage")
const { useSession: mockedSession } = await import("../../../src/session/session")
// The page's current session is the mocked one, as its views and the operations support read it.
testCore().current.open.set(mockedSession())
const fireEvent = vi.spyOn(testAnalytics(), "fireEvent").mockImplementation(h.event)
afterAll(() => fireEvent.mockRestore())
const demoActive = vi.spyOn(testDemo(), "active").mockImplementation(() => h.demo)
afterAll(() => demoActive.mockRestore())
const { MigrationDetectionMount } = await import(
  "../../../src/ui/migration/MigrationDetectionMount/MigrationDetectionMount"
)
const { openMigrationDialog, useUpgradeStatus } = await import(
  "@obsidion/wallet-features/flows/migration/useMigrationDialog"
)
const { platformStorage } = await import("../../../src/platform/storage/platformStorage")
/** The page the upgrade's marks and lock read, over the suite's current config. */
const lockPage = () => ({ config: h.config, platform: { storage: platformStorage } })
/** The lock's reads, over the session's rotation marks. */
const lockSession = () => ({ page: lockPage(), rotationMarks: mockedSession().rotationMarks })
const { resetApprovals } = await import("@obsidion/wallet-features/flows/migration/approvalGate")
const incomplete: HistoricResidualSummary = {
  tuple: { portal: "0x" + "01".repeat(20), l2Token: "0x" + "01".repeat(32) } as never,
  balance: 0n,
  frozen: false,
  sweptDeposits: 0,
  inTransitDeposits: 0,
  inTransitAmount: 0n,
  waitingDeposits: 0,
  waitingAmount: 0n,
  paylinkEscrows: 0,
  lockedPaylinks: [],
  paylinkCandidates: [],
  frozenLinks: [],
  incomplete: true,
  hasResiduals: true,
  awaitingFreeze: false,
}

let container: HTMLDivElement
let root: Root
const freshRoot = () => {
  root = pageRoot(container)
}
let client: QueryClient

beforeEach(() => {
  enter(null)
  vi.useFakeTimers()
  vi.clearAllMocks()
  h.networkReady = true
  h.railPending = undefined
  h.railReadFailed = false
  h.registrations = []
  h.registrationsFailed = false
  h.demo = false
  h.keyFor = undefined
  h.savings = { lines: [] }
  h.account.obsidionAccount = ACCOUNT
  walletStorage.removeItem("webwallet.upgradeLock/0xabc")
  walletStorage.removeItem("webwallet.version/0xabc")
  h.probe.mockResolvedValue(null)
  h.recordState.mockResolvedValue("none")
  // 1 Choose shows once a session: these tests start from the offer.
  sessionStorage.setItem("zkm:upgrade-choose-shown", "1")
  sessionStorage.setItem("zkm:upgrade-moving-shown", "1")
  sessionStorage.setItem("zkm:upgrade-reopen-shown", "1")
  h.reconcile.mockResolvedValue(undefined)
  h.outOfDate.set({ status: "ready", value: false, refreshing: false })
  h.reloadLater.set(false)
  h.asset.current = { tokenService: undefined, loadAssets: async () => {} }
  client = new QueryClient()
  container = document.createElement("div")
  document.body.appendChild(container)
  freshRoot()
})

afterEach(() => {
  resetApprovals()
  act(() => root.unmount())
  client.clear()
  container.remove()
  vi.useRealTimers()
})

let upgradeStatus = () => ({} as ReturnType<typeof useUpgradeStatus>)
function Status() {
  const status = useUpgradeStatus()
  upgradeStatus = () => status
  return null
}

/** Mounts, then asks for the dialog as Home's banner does, unless `request` is false. */
async function render({ request = true } = {}) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <MigrationDetectionMount transactions={() => null} />
        </MemoryRouter>
        <Status />
      </QueryClientProvider>,
    )
  })
  if (request) await act(async () => openMigrationDialog())
}
const withTokenService = () => {
  h.asset.current = { tokenService: {}, loadAssets: async () => {} }
}

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === label)
const upgradeSheet = () => document.querySelector('[data-testid="cutover-move-funds"]')
/** The offer's start: the dialog's, or 2 Sign's in the full-screen upgrade. */
const upgradeButton = () =>
  document.querySelector<HTMLButtonElement>('[data-testid="cutover-confirm-upgrade"]') ??
  button("Upgrade now") ??
  button("Confirm with passkey")
/** A stopped run's way on: a reopen screen's (S1 to S3), else the dialog's. */
const continueButton = () => button("Restart upgrade") ?? button("Retry") ?? button("Start again")
/** Continues a stopped run, through 2 Sign when S1 starts it again. */
async function continueStopped() {
  const start = !!button("Start again")
  await act(async () => continueButton()!.click())
  if (start) await act(async () => upgradeButton()!.click())
}
/** Starts the upgrade from 1 Choose through 2 Sign, from an open 2 Sign, or from the dialog. */
async function startUpgrade() {
  const choose = document.querySelector<HTMLButtonElement>('[data-testid="cutover-upgrade"]')
  if (choose && !upgradeSheet()) await act(async () => choose.click())
  await act(async () => upgradeButton()!.click())
}

const screen = (id: string) => document.querySelector(`[data-testid="${id}"]`)
/** A figures card on `testId`'s page or sheet. */
const figuresCard = (testId: string) => !!screen(testId)?.querySelector(".ww-cutover__details")

const frozenSession = (quote: Partial<MigrationSourceQuote>) =>
  h.metadataSession.mockResolvedValue({
    controller: { load: async () => {}, getSnapshot: () => null, subscribe: () => () => {} },
    service: {
      quote: async () => ({ movable: 0n, stranded: 0n, waiting: 0n, ...quote }),
      needsMigration: async () => false,
    },
  })

export {
  BOOTED_PORTAL,
  enter,
  stored,
  h,
  notes,
  freeze,
  lockPage,
  lockSession,
  incomplete,
  root,
  client,
  container,
  freshRoot,
  withTokenService,
  upgradeStatus,
  Status,
  render,
  screen,
  figuresCard,
  button,
  upgradeSheet,
  upgradeButton,
  continueButton,
  continueStopped,
  startUpgrade,
  frozenSession,
}
