/**
 * Guards: the backup entry waits for its reads, fails closed, counts Savings and refunds, and reads
 * the chain again as Main Account's balance changes.
 */
import { act } from "react"
import { testPage, testCore, closeTestSession, pageRoot } from "../../support/page"
import { assignReads, fakeExecutors } from "../../support/fakeReads"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { setIdentity } from "../../support/identity"
import {
  fixed,
  memoryStore,
  recordOf,
  type BalanceView,
  type PaylinkTransaction,
  type ReplayedMove,
} from "@obsidion/front-core"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const PORTAL = `0x${"70".repeat(20)}`
const EXECUTORS = fakeExecutors(PORTAL)
const ONE_KEY = `0x${"11".repeat(32)}`
const NOW = 1_800_000_000

const DAI = 10n ** 18n
/** What the add moves, as each test sets it: Main Account's token, and Savings' shares. */
let moving = [{ token: "0xmain", cap: 5n * DAI }]
/** What each balance the add moves holds on chain. */
let held = 3n * DAI
/** The balances' read waits for this, and fails while `readFails` is set. */
let reading: Promise<void> = Promise.resolve()
let readFails = false
vi.mock(
  "../../../../wallet-features/src/flows/backupPasskey/backupMoveTokens",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../wallet-features/src/flows/backupPasskey/backupMoveTokens")
    >()),
    readMoveBalances: async () => {
      await reading
      if (readFails) throw new Error("rpc down")
      return moving.map(({ token, cap }) => ({
        token,
        cap,
        shape: { notes: [held], depositTotal: 0n, balance: held },
      }))
    },
  }),
)
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  readBridgeDestination: async () => ({}),
  fundingAmount: async () => ({
    amount: 2n * DAI,
    credited: DAI,
    breakdown: { sweepTip: DAI / 2n },
  }),
  readSpendShape: async () => ({ notes: [3n * DAI], depositTotal: 0n, balance: 3n * DAI }),
}))

const { useBackupEntryFacts } = await import(
  "@obsidion/wallet-features/flows/backupPasskey/useBackupEntryFacts"
)
const { backupChainReads } = await import(
  "@obsidion/wallet-features/flows/backupPasskey/backupPasskeyFacts"
)
const { activeNamespace, switchSession, useSession } = await import("../../../src/session/session")
const { openTestSession } = await import("../../support/session")
const { pageSessionDeps } = await import("../../../src/app/sessionDeps")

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

let entry: ReturnType<typeof useBackupEntryFacts> | undefined
let facts: ReturnType<typeof useBackupEntryFacts>["facts"] | undefined
/** Whether a tap of Add has the entry read, and the facts each render showed. */
let active = true
const renders: (typeof facts)[] = []
function Probe() {
  entry = useBackupEntryFacts(useSession(), active, {
    holdings: { pending: false, total: 0n, recordedMain: 0n, recordedSavings: 0n },
    upgrade: "released",
  })
  facts = entry.facts
  renders.push(facts)
  return null
}

let container: HTMLDivElement
let root: Root
/** The session's paylink sweep: its latest pass's outcome, and the wakes the entry asked for. */
const rescanned = memoryStore<boolean | undefined>(undefined)
const wake = vi.fn()
const markPaylinksRescanned = (complete: boolean) => rescanned.set(complete)
/** Whether the session has read every Savings move the account made. */
const savingsReplayed = memoryStore(true)
/** Main Account's balance as the session shows it. */
const MAIN: BalanceView = {
  main: { atomic: 3n * DAI },
  readThisSession: true,
  readTokens: new Set(),
  known: true,
  syncing: false,
  progress: null,
  readAt: undefined,
  token: null,
  anchor: undefined,
}
const mainBalance = memoryStore(MAIN)

beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  rescanned.set(undefined)
  savingsReplayed.set(true)
  wake.mockClear()
  const open = switchSession(
    activeNamespace(testCore().device),
    pageSessionDeps({
      ...testPage(),
      wallClock: memoryStore(NOW * 1000).readonly,
      speedupEstimator: fixed("speedupEstimator", { calibrate: async () => undefined }) as never,
    }),
  )
  assignReads(open.page.chain, {
    currentTxAmountCap: async () => 5n * DAI,
    feeTokenBridgeTuple: async () => ({ portal: PORTAL, ...EXECUTORS.tuple }),
    withdrawalExecutorAt: EXECUTORS.withdrawalExecutorAt,
    multiStepExecutor: async () => undefined,
  })
  Object.assign(open, {
    wallet: fixed("wallet", {
      node: { getL1Constants: async () => ({ epochDuration: 32, slotDuration: 36 }) },
      createObsidionAccount: async () => ({ getAddress: () => ({ toString: () => ONE_KEY }) }),
    }),
    contractService: fixed("contractService", {}),
    savingsReplayed: savingsReplayed.readonly,
    paylinkSweep: {
      rescanned: rescanned.readonly,
      checking: memoryStore(false).readonly,
      recheck: wake,
    },
  })
  // The session is unlocked: its wallet builds the one-key account.
  vi.spyOn(open.auth, "sessionKeys").mockResolvedValue({
    secretKey: {},
    authProvider: { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] },
  } as never)
  Object.defineProperty(open, "balances", {
    configurable: true,
    value: {
      view: mainBalance.readonly,
      records: memoryStore({ hydrated: true, entries: [] }).readonly,
    },
  })
  // The session's own read sees its own services, not the ones given here.
  Object.defineProperty(open, "backupChainReads", {
    configurable: true,
    value: backupChainReads(open.page.query, open),
  })
  facts = undefined
  active = true
  renders.length = 0
  container = document.createElement("div")
  document.body.appendChild(container)
  root = pageRoot(container)
  await act(async () => root.render(<Probe />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  closeTestSession()
  moving = [{ token: "0xmain", cap: 5n * DAI }]
  held = 3n * DAI
  reading = Promise.resolve()
  readFails = false
  mainBalance.set(MAIN)
})

const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)))
const links = () => (typeof facts === "object" ? facts.links : facts)
const balanceRead = () => (typeof facts === "object" ? facts.balance : facts)
const sync = () =>
  act(async () => {
    openTestSession().milestones.mark("firstBalance")
    openTestSession().milestones.mark("movesReplayed")
  })

beforeEach(() => setIdentity({ address: ONE_KEY }))

describe("the backup entry's open paylinks on a fresh device", () => {
  beforeEach(sync)

  it("waits for the rescan, then counts the link it rebuilt after the entry mounted", async () => {
    await settle()
    expect(facts).toBe("checking")

    await act(async () => {
      await openTestSession().transfers.importHistoricRows([rebuilt])
      markPaylinksRescanned(true)
    })
    await settle()
    expect(links()).toBe(1)
  })

  it("reads unreadable while the latest pass failed, and its retry starts another", async () => {
    await act(async () => markPaylinksRescanned(false))
    await settle()
    expect(facts).toBe("unreadable")

    await act(async () => entry!.refresh())
    expect(wake).toHaveBeenCalledOnce()
    await act(async () => markPaylinksRescanned(true))
    await settle()
    expect(links()).toBe(0)
  })
})

describe("the backup entry's chain read", () => {
  it("stays on checking until the device has synced", async () => {
    await act(async () => markPaylinksRescanned(true))
    await settle()
    expect(facts).toBe("checking")

    await sync()
    await settle()
    expect(links()).toBe(0)
  })

  it("reads again when Main Account's balance changes, so a deposit that lands counts", async () => {
    await sync()
    await act(async () => markPaylinksRescanned(true))
    await settle()
    const balance = () => (typeof facts === "object" ? facts.balance : facts)
    expect(balance()).toBe(3n * DAI)

    held = 100n * DAI
    await act(async () => mainBalance.set({ ...MAIN, main: { atomic: held } }))
    await settle()
    expect(balance()).toBe(100n * DAI)
  })

  it("reads unreadable while its read fails, and checking while a retry reads again", async () => {
    readFails = true
    await sync()
    await act(async () => markPaylinksRescanned(true))
    await settle()
    expect(facts).toBe("unreadable")

    readFails = false
    let release!: () => void
    reading = new Promise((resolve) => (release = resolve))
    await act(async () => entry!.refresh())
    await settle()
    expect(facts).toBe("checking")
    await act(async () => release())
    await settle()
    expect(balanceRead()).toBe(3n * DAI)

    readFails = true
    await act(async () => entry!.refresh())
    await settle()
    expect(facts).toBe("unreadable")
  })

  it("reads the chain again each time the entry shows", async () => {
    await sync()
    await act(async () => markPaylinksRescanned(true))
    await settle()
    expect(balanceRead()).toBe(3n * DAI)

    held = 100n * DAI
    await act(async () => root.render(null))
    await act(async () => root.render(<Probe />))
    await settle()
    expect(balanceRead()).toBe(100n * DAI)
  })

  it("shows checking while inactive and on a second tap's first render, then that tap's read", async () => {
    await sync()
    await act(async () => markPaylinksRescanned(true))
    await settle()
    expect(balanceRead()).toBe(3n * DAI)

    active = false
    await act(async () => root.render(<Probe />))
    expect(facts).toBe("checking")

    held = 100n * DAI
    renders.length = 0
    active = true
    await act(async () => root.render(<Probe />))
    expect(renders[0]).toBe("checking")
    await settle()
    expect(balanceRead()).toBe(100n * DAI)
  })

  it("counts the sends that move Savings' shares beside Main Account's", async () => {
    moving = [...moving, { token: "0xsavings", cap: 2n * DAI }]
    await sync()
    await act(async () => markPaylinksRescanned(true))
    await settle()
    // Each balance reads 3 DAI: one send under Main's cap, two under Savings'.
    expect(typeof facts === "object" && facts.moves).toBe(3)
  })

  it("counts a link's refund into Main Account's move, and holds on a create in flight", async () => {
    await sync()
    await act(async () => {
      await openTestSession().transfers.importHistoricRows([
        { ...rebuilt, amountAtomic: (3n * DAI).toString() },
      ])
      markPaylinksRescanned(true)
    })
    await settle()
    // The 2 DAI funding leaves 1 of the 3 DAI held, and with 3 DAI refunded, 4 DAI moves in one
    // send under a 5 DAI cap.
    expect(facts).toMatchObject({ links: 1, moves: 1 })
    expect(typeof facts === "object" && facts.linkHold).toBeUndefined()

    await act(async () => {
      // A create in flight: its link is filed, its operation not yet sent.
      const { operations, paylinks } = openTestSession()
      await operations.begin({ operationId: "create-1", flow: "paylink-create", summary: "$1" })
      const draft = recordOf({ ...rebuilt, payToEmailSecret: `0x${"66".repeat(32)}` })
      await paylinks.put({
        ...draft,
        operationId: "create-1",
        amountAtomic: DAI,
        txHash: undefined,
      })
    })
    await settle()
    expect(facts).toMatchObject({ links: 1, linkHold: { kind: "creating" } })
  })
})

/** A move into a vault, rebuilt from its burn and waiting for its deposit. */
const vaultMove: ReplayedMove = {
  id: "replayed-0xb1",
  holdingId: "fea-vault-svdai",
  rail: "executor",
  destination: `0x${"5d".repeat(20)}`,
  direction: "in",
  amount: 100n * DAI,
  nonce: "0x02",
  recipientCommitment: "0x03",
  scanFrom: 0n,
  withdrawalId: `0x${"0d".repeat(32)}`,
  phase: "burned",
  startTime: (NOW - 600) * 1000,
  replayedFrom: `0x${"b1".repeat(32)}`,
}

describe("the backup entry on a fresh device with a Savings move in flight", () => {
  beforeEach(() => markPaylinksRescanned(true))

  it("checks after the moves replay outlasts its wait, and never offers the add", async () => {
    savingsReplayed.set(false)
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      await act(async () => openTestSession().milestones.mark("firstBalance"))
      await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000))
    } finally {
      vi.useRealTimers()
    }
    await settle()
    expect(facts).toBe("checking")
  })

  it("checks until the rail-change replay rebuilds the move, then waits for it to land", async () => {
    // The first pass ran with no vault rail: it marks the milestone with no move to show.
    savingsReplayed.set(false)
    await sync()
    await settle()
    expect(facts).toBe("checking")

    await act(async () => {
      await openTestSession().moves.apply(vaultMove.id, { type: "replayed", record: vaultMove })
      savingsReplayed.set(true)
    })
    await settle()
    expect(facts).toMatchObject({ savingsMoving: true })

    await act(async () => {
      const { moves } = openTestSession()
      await moves.apply(vaultMove.id, {
        type: "depositSeen",
        txHash: `0x${"de".repeat(32)}`,
        deposit: { inboxIndex: 1n, amount: 100n * DAI, at: NOW * 1000 },
      })
      await moves.apply(vaultMove.id, { type: "claimed", at: NOW * 1000 })
    })
    await settle()
    expect(facts).toMatchObject({ savingsMoving: false, balance: 3n * DAI })
  })
})
