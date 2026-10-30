/**
 * The backup entry's facts on a fresh device. Its links reach storage only once the rescan rebuilds
 * them from chain, after the entry mounted, so the entry waits for that rescan and reads again as
 * rows land. It also waits for the device to sync, and for the session's Savings.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  memoryStore,
  type PaylinkTransaction,
  type ResourceState,
  type SavingsSource,
} from "@obsidion/front-core"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const ONE_KEY = `0x${"11".repeat(32)}`
const OTHER = `0x${"22".repeat(32)}`
const NOW = 1_800_000_000

vi.mock("../../../src/features/withdraw/useWithdrawals", () => ({
  useWithdrawals: () => ({ hydrated: true, records: [] }),
}))
vi.mock("../../../src/features/migration/oldVersionBalance", () => ({
  useOldVersionHoldings: () => ({ pending: false, total: 0n }),
}))
vi.mock("../../../src/features/migration/upgradeLock", () => ({
  useUpgradeLock: () => ({ state: "released" }),
}))
vi.mock("../../../src/features/identity/walletIdentity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/features/identity/walletIdentity")>()),
  loadWalletIdentity: () => ({ address: ONE_KEY }),
}))
vi.mock("../../../src/features/onboarding/registrationResume", () => ({
  unlockedSessionKeys: async () => ({
    account: { getAddress: () => ({ toString: () => ONE_KEY }) },
  }),
}))
const DAI = 10n ** 18n
vi.mock("../../../src/features/token/oxideToken", () => ({
  currentTxAmountCap: async () => 5n * DAI,
}))
vi.mock("../../../src/config/classArtifacts", () => ({ getWebOxideToken: async () => ({}) }))
vi.mock("../../../src/config/oxideTuple", () => ({
  getFeeTokenBridgeTuple: async () => ({}),
  l1PublicClient: () => ({}),
  requireTupleField: () => "0x",
}))
vi.mock("../../../src/features/savings/savingsGateway", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/features/savings/savingsGateway")>()),
  getSavingsTuple: async () => ({}),
}))
vi.mock("../../../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/config/env")>()),
  getConfig: () => ({}),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  readBridgeDestination: async () => ({}),
  fundingAmount: async () => ({ amount: 2n * DAI, credited: DAI, breakdown: {} }),
  readSpendShape: async () => ({ notes: [3n * DAI], depositTotal: 0n, balance: 3n * DAI }),
}))

/** The session's Savings, as each test sets it. */
const savings = memoryStore<ResourceState<SavingsSource | null>>({ status: "ready", value: null })
const retrySavings = vi.fn()
vi.mock("../../../src/platform/session", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../src/platform/session")>()
  const resource = { ...savings.readonly, retry: retrySavings }
  return {
    ...real,
    useSession: () => Object.create(real.useSession(), { savings: { value: resource } }),
  }
})

const { useBackupEntryFacts } = await import(
  "../../../src/features/backupPasskey/backupPasskeyFacts"
)
const { markPaylinksRescanned, providePaylinkRescan } = await import(
  "../../../src/features/paylink/paylinkRescanState"
)
const { activeNamespace, closeSession, switchSession, session } = await import(
  "../../../src/platform/session"
)

/** A link the account made on another device, as the rescan rebuilds it. */
const rebuilt: PaylinkTransaction = {
  action: "Pay To Email",
  emailPaymentAction: "Pay To Email",
  flavor: "direct",
  status: "success",
  timestamp: (NOW - 600) * 1000,
  txHash: `0x${"ab".repeat(32)}`,
  paylink: "https://wallet.example/link#frag",
  payToEmailSecret: `0x${"44".repeat(32)}`,
  fallbackSecret: `0x${"55".repeat(32)}`,
  obsidionAccountAddress: ONE_KEY,
  fromClaimable: 0,
  untilClaimable: NOW + 86_400,
  refundableUntil: NOW + 86_400,
} as PaylinkTransaction

const wallet = {} as never
const contractService = {} as never
let entry: ReturnType<typeof useBackupEntryFacts> | undefined
let facts: ReturnType<typeof useBackupEntryFacts>["facts"] | undefined
function Probe() {
  entry = useBackupEntryFacts(wallet, contractService, true)
  facts = entry.facts
  return null
}

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  // A pass for another account leaves this one's unread.
  markPaylinksRescanned(OTHER, true)
  const { activity } = switchSession(activeNamespace())
  for (const row of await activity.all()) await activity.remove(row.id)
  facts = undefined
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => root.render(<Probe />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  closeSession()
  savings.set({ status: "ready", value: null })
  retrySavings.mockClear()
})

const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)))
const openLink = () => (typeof facts === "object" ? facts.openLink : facts)
const sync = () =>
  act(async () => {
    session().milestones.mark("firstBalance")
    session().milestones.mark("movesReplayed")
  })

describe("the backup entry's open paylink on a fresh device", () => {
  beforeEach(sync)

  it("waits for the rescan, then sees the link it rebuilt after the entry mounted", async () => {
    await settle()
    expect(facts).toBe("checking")

    await act(async () => {
      await session().activity.importHistoricRows([rebuilt])
      markPaylinksRescanned(ONE_KEY, true)
    })
    await settle()
    expect(openLink()).toBe(true)
  })

  it("sees a link that lands after the rescan finished", async () => {
    await act(async () => markPaylinksRescanned(ONE_KEY, true))
    await settle()
    expect(openLink()).toBe(false)

    await act(async () => {
      await session().activity.importHistoricRows([rebuilt])
    })
    await settle()
    expect(openLink()).toBe(true)
  })

  it("reads unreadable while the latest pass failed, and its retry starts another", async () => {
    const rerun = vi.fn()
    const withdraw = providePaylinkRescan(rerun)
    await act(async () => markPaylinksRescanned(ONE_KEY, false))
    await settle()
    expect(facts).toBe("unreadable")

    await act(async () => entry!.refresh())
    expect(rerun).toHaveBeenCalledOnce()
    await act(async () => markPaylinksRescanned(ONE_KEY, true))
    await settle()
    expect(openLink()).toBe(false)
    withdraw()
  })
})

describe("the backup entry's waits", () => {
  const source = (quote = vi.fn(async () => ({}))) => ({ quote } as unknown as SavingsSource)

  it("stays on checking until the device has synced", async () => {
    await act(async () => markPaylinksRescanned(ONE_KEY, true))
    await settle()
    expect(facts).toBe("checking")

    await sync()
    await settle()
    expect(openLink()).toBe(false)
  })

  it("reads the shares through the session's Savings, and checks again while it rebuilds", async () => {
    await sync()
    await act(async () => markPaylinksRescanned(ONE_KEY, true))
    const quote = vi.fn(async () => ({}))
    await act(async () => savings.set({ status: "ready", value: source(quote) }))
    await settle()
    expect(quote).toHaveBeenCalledWith("out", 3n * DAI)
    expect(typeof facts === "object" && facts.savingsHeld).toBe(true)

    await act(async () => savings.set({ status: "pending" }))
    expect(facts).toBe("checking")

    await act(async () => savings.set({ status: "ready", value: source() }))
    await settle()
    expect(typeof facts === "object" && facts.savingsHeld).toBe(true)
  })

  it("reads unreadable while Savings failed to open, and its retry opens it again", async () => {
    await sync()
    await act(async () => markPaylinksRescanned(ONE_KEY, true))
    await act(async () => savings.set({ status: "failed", error: new Error("node down") }))
    expect(facts).toBe("unreadable")

    await act(async () => entry!.refresh())
    expect(retrySavings).toHaveBeenCalledOnce()
  })
})
