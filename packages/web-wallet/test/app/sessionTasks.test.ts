// @vitest-environment node
// What an account session's tasks read from its deps when they run, not when they are built.
import { afterEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Network } from "@obsidion/core/constants"
import {
  encodeRecord,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  openSession,
  registrationId,
  type SessionDeps,
  type SessionFeatures,
  stashClaimLink,
} from "@obsidion/front-core"
import { pageSessionDeps } from "../../src/app/sessionDeps"
import { webFront, webPorts } from "../../src/app/sessionTasks"
import { sessionTasks, type SessionFront } from "@obsidion/wallet-features/flows/sessionTasks"
import type { FrontPorts, TaskGroup } from "@obsidion/wallet-features/flows/sessionFront"
import type { MessagingClient, MessagingPort } from "@obsidion/wallet-features/flows/contacts/inbox"
import { PreviousAccountWatcher } from "@obsidion/wallet-features/flows/backupPasskey/previousAccountWatcher"
import type { WebWalletConfig } from "../../src/config/env"
import { setUpgradeStatus } from "@obsidion/wallet-features/flows/migration/upgradeStatus"
import { checkUpgradeLock } from "@obsidion/wallet-features/flows/migration/upgradeLock"
import { linkIdentity } from "@obsidion/wallet-features/flows/paylink/linkIdentity"
import { TICKET_CLAIM_IO } from "@obsidion/wallet-features/flows/paylink/ticketClaim"
import { platformStorage } from "../../src/platform/storage/platformStorage"
import { tabStash } from "../../src/platform/storage/tabStash"
import { PAYLINK_FRAGMENT } from "../../../wallet-features/test/fixtures/scanPayloads"
import { later } from "../../../front-core/test/engine/taskTable"
import { testPage } from "../support/page"
import { testDemo } from "../support/demo"
import { pendingRecord } from "../support/registrationFixtures"

type Core = Parameters<SessionDeps["features"]>[0]
const WALLET = { networkId: "0xnet" }
const MANIFEST_URL = "http://profile-oxide.test/sandbox.json"
const L2_ADDRESS = `0x${"0a".repeat(32)}` as const
const ACCOUNT = { getAddress: () => ({ toString: () => L2_ADDRESS }) }
const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** An account's session whose wallet, account and token are ready, running only `names`. */
function open(
  names: string[] | "all",
  over: Partial<Core> = {},
  sessionOver: Partial<SessionDeps> = {},
  {
    front,
    secretKey,
  }: { front?: (page: SessionDeps["page"]) => SessionFront; secretKey?: Fr } = {},
) {
  let services: SessionFeatures["parts"] | undefined
  let tasks: SessionFeatures["tasks"] = []
  let listed: string[] = []
  const features = (core: Core) => {
    const ready = {
      ...core,
      account: fixed("account", ACCOUNT),
      token: fixed("token", {}),
      ...over,
    }
    const real = (front ? sessionTasks(page.page, front(page.page)) : page.features)(
      ready as unknown as Core,
    )
    services = real.parts
    listed = real.tasks.map((t) => t.name)
    tasks = names === "all" ? real.tasks : real.tasks.filter((t) => names.includes(t.name))
    return { ...real, tasks }
  }
  const page = pageSessionDeps(testPage()).open({ id: "a", prefix: "a." })
  const deps: SessionDeps = {
    ...page,
    database: openDatabase(memoryBackend()),
    wallet: fixed("wallet", WALLET) as never,
    features,
    ...sessionOver,
  }
  vi.spyOn(deps.page.activeSince, "get").mockReturnValue(5)
  const getSecretKey = vi
    .spyOn(deps.page.auth, "getSecretKey")
    .mockResolvedValue(secretKey as never)
  const session = openSession(deps)
  ends.push(session.close)
  return { session, services: services!, tasks, listed, getSecretKey }
}

describe("an account session's tasks", () => {
  // The order the web's session listed its Tasks in before the shared front picked them by group.
  it("list every Task in the web's order when the front picks no group", () => {
    expect(open([]).listed).toEqual([
      "bridgeInTracker",
      "bridgeInRebuild",
      "sipaBroadcasts",
      "fpcRefuel",
      "registrationDetection",
      "registrationIdentity",
      "registrationRefunds",
      "registrationSavedFunding",
      "registrationEntry",
      "registrationRederive",
      "registrationHeal",
      "sipaCheck",
      "sipaScan",
      "sipaClaim",
      "receiveCode",
      "payDetailsRebuild",
      "payDetailsPublish",
      "splitsRebuild",
      "splitsPublish",
      "backupRotation",
      "reorg",
      "operationsSettle",
      "interruptedSweep",
      "linkCashOutRescan",
      "xmtpStream",
      "xmtpProbe",
      "xmtpSweep",
      "xmtpCatchUp",
      "transferScan",
      "withdrawalRescan",
      "releaseRequests",
      "savingsLookup",
      "settleMoves",
      "replayMoves",
      "oldVersionWithdrawals",
      "historicActivity",
      "historicContacts",
      "paylinkSweep",
      "ticketClaim",
      "movedAccountCatchUp",
      "oldVersionsByRecord",
      "walletOpenedReport",
      "previousAccountFind",
      "previousAccountHistory",
      "previousAccountScan",
      "provingMarks",
      "withdrawReports",
      "moveReports",
      "backupReports",
      "notificationStamps",
      "claimReversalReports",
      "reorgReports",
      "backupAddEndingReports",
      "bugReportChecks",
      "payerApprovals",
      "sentRecipientApprovals",
      "incomingRequestTrim",
      "ensContactNames",
      "l1HistoryContacts",
    ])
  })

  it("build the SIPA parts with no request but the page's manifest while no SIPA Task is listed", async () => {
    const asked: string[] = []
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(String(url))
      throw new Error("offline")
    })
    const { listed, services } = open(
      "all",
      {},
      {},
      {
        front: (page) =>
          webFront(page, { ...webPorts(testDemo(), Network.TESTNET), run: new Set() }),
        secretKey: Fr.random(),
      },
    )
    // The SIPA keys build with the account's key: their one read is the page's manifest.
    await vi.waitFor(() => expect(services.sipaKeys!.get().status).toBe("failed"))
    expect(listed).toEqual([])
    expect(new Set(asked)).toEqual(new Set([MANIFEST_URL]))
  })

  it("need the catch-up, wallet-opened and fixed-report ports only while the groups that read them run", () => {
    const { catchUp, markWalletOpened, fixedBugReports, ...phone } = webPorts(
      testDemo(),
      Network.TESTNET,
    )
    const front = (ports: FrontPorts) => ({
      front: (page: SessionDeps["page"]) => webFront(page, ports),
    })
    const stage2 = new Set<TaskGroup>([
      "scan",
      "linkSweep",
      "reorg",
      "operations",
      "provingMarks",
      "fees",
    ])
    expect(open([], {}, {}, front({ ...phone, run: stage2 })).listed).toEqual([
      "fpcRefuel",
      "reorg",
      "operationsSettle",
      "interruptedSweep",
      "transferScan",
      "paylinkSweep",
      "provingMarks",
    ])
    expect(() => open([], {}, {}, front({ ...phone, catchUp }))).toThrow(
      expect.objectContaining({
        code: "config.invalid",
        detail: expect.stringContaining("markWalletOpened"),
      }),
    )
    expect(() => open([], {}, {}, front({ ...phone, markWalletOpened }))).toThrow(
      expect.objectContaining({
        code: "config.invalid",
        detail: expect.stringContaining("catchUp port"),
      }),
    )
    expect(() => open([], {}, {}, front({ ...phone, catchUp, markWalletOpened }))).toThrow(
      expect.objectContaining({
        code: "config.invalid",
        detail: expect.stringContaining("fixedBugReports port"),
      }),
    )
  })

  it("give each account session a previous-account watcher of its own", () => {
    const first = open([]).services.previousAccount
    const second = open([]).services.previousAccount
    expect(first).toBeInstanceOf(PreviousAccountWatcher)
    expect(second).toBeInstanceOf(PreviousAccountWatcher)
    expect(second).not.toBe(first)
  })

  it("stop the session's previous-account watcher when the session closes", () => {
    const stop = vi.spyOn(PreviousAccountWatcher.prototype, "stop")
    const { session } = open([])
    expect(stop).not.toHaveBeenCalled()
    session.close()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it("end the operations interrupted before the tab became active, as of that time", async () => {
    const wallet = later("wallet")
    const { session } = open(["interruptedSweep"], {}, { wallet: wallet.service as never })
    const { operations } = session
    await operations.ready
    for (const [operationId, at] of [
      ["before", 4],
      ["after", 6],
    ] as const) {
      await operations.begin({ operationId, flow: "send", summary: "$5" }, at)
      await operations.apply(operationId, { type: "proving", at })
    }
    wallet.ready(WALLET)
    const states = () =>
      Object.fromEntries(operations.view.get().records.map((r) => [r.operationId, r.state]))
    await vi.waitFor(() => expect(states()).toEqual({ before: "failed", after: "local" }))
  })

  it("hold no SIPA keys while the page's auth has no secret key to derive them from", async () => {
    const { services, getSecretKey } = open([])
    await vi.waitFor(() => expect(getSecretKey).toHaveBeenCalledOnce())
    expect(services.sipaKeys!.get()).toEqual({ status: "pending" })
  })

  // The claim's cadence is a poll of the chain: a change on the page itself has to run it.
  it.each([
    ["its signup's registration is saved", false, async () => {}],
    [
      "the account's upgrade lock is read",
      true,
      (config: WebWalletConfig) =>
        checkUpgradeLock({ config, platform: { storage: platformStorage } }, L2_ADDRESS),
    ],
    [
      "the upgrade check ends",
      true,
      async () => setUpgradeStatus({ state: "none", registration: false }),
    ],
  ])("pass the ticket claim again once %s, ahead of its cadence", async (_, saved, change) => {
    const tab = new Map<string, string>()
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => tab.get(key) ?? null,
      setItem: (key: string, value: string) => void tab.set(key, value),
      removeItem: (key: string) => void tab.delete(key),
    })
    vi.stubGlobal("location", { origin: "https://wallet.test" })
    vi.stubGlobal("fetch", async () => Promise.reject(new Error("offline")))
    stashClaimLink(tabStash, PAYLINK_FRAGMENT)
    tab.set(
      `obsidion.link-read:${linkIdentity(PAYLINK_FRAGMENT)}`,
      JSON.stringify({
        url: "u",
        fragment: PAYLINK_FRAGMENT,
        status: "unclaimed",
        flavor: "direct",
      }),
    )
    // Read on each pass that finds the signup ready for its claim.
    const chainSeconds = vi.spyOn(TICKET_CLAIM_IO, "chainSeconds").mockResolvedValue(0)
    const { session, tasks } = open(
      ["ticketClaim"],
      { teeSigner: fixed("teeSigner", {}) as never },
      { contractService: fixed("contractService", {}) as never },
    )
    ends.push(() => setUpgradeStatus({ state: "checking", registration: false }))
    await Promise.all([session.registrations.ready, session.withdrawals.ready])
    const record = pendingRecord({
      l2Address: L2_ADDRESS,
      terms: {
        deadline: Math.floor(Date.now() / 1000) + 3_600,
        fee: "1",
        minDeposit: "0",
        paylinkFunded: true,
        paylinkId: linkIdentity(PAYLINK_FRAGMENT),
      },
    })
    const save = () =>
      session.db.write(async (w) =>
        w.put(`acct/registrations/${registrationId(record.sipaAddress)}`, encodeRecord(record)),
      )
    if (saved) await save()
    await session.wake(tasks[0]!)
    const passes = chainSeconds.mock.calls.length
    await (saved ? change(session.page.config) : save())
    await vi.waitFor(() => expect(chainSeconds.mock.calls.length).toBeGreaterThan(passes))
  })
})

describe("an account session's messaging", () => {
  /** An account's session over a front whose every client build is kept, with its page's showing. */
  function messagingSession() {
    const clients: { closed: boolean }[] = []
    const messaging: MessagingPort = {
      supported: true,
      deriveDbKey: async () => new Uint8Array(32),
      createClient: async () => {
        const client = { closed: false, close: () => void (client.closed = true) }
        clients.push(client)
        return client as unknown as MessagingClient
      },
      deviceSync: false,
      allowNonContactRequests: () => true,
    }
    const shown = memoryStore(true)
    const { session } = open(
      [],
      {},
      { visible: shown.readonly },
      { front: (page) => webFront(page, { ...webPorts(testDemo(), Network.TESTNET), messaging }) },
    )
    return { session, shown, clients }
  }

  /** Long enough for a build that may start to reach its client. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

  it("builds the client only while the page shows and once the first balance is read, and a hide closes it", async () => {
    const { session, shown, clients } = messagingSession()
    await settle()
    expect(clients).toEqual([])

    shown.set(false)
    session.milestones.mark("firstBalance")
    await settle()
    expect(clients).toEqual([])

    shown.set(true)
    await vi.waitFor(() => expect(clients).toHaveLength(1))
    shown.set(false)
    await vi.waitFor(() => expect(clients[0]!.closed).toBe(true))
  })

  it("closes the client when the session closes", async () => {
    const { session, clients } = messagingSession()
    session.milestones.mark("firstBalance")
    await vi.waitFor(() => expect(clients).toHaveLength(1))

    session.close()

    await vi.waitFor(() => expect(clients[0]!.closed).toBe(true))
  })
})
