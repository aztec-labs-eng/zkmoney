/**
 * The account's XMTP inbox over its client: a fresh installation's history import and a received
 * request's row, through its driver; then the client Service, the driver over it and the inbox's
 * Tasks in a Runtime: the catch-up gate, the device-sync Tasks, what hiding the page stops, and the
 * sends that wait for the client. The client is an in-memory fake; the stores are the real ones
 * over memory.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  createContacts,
  createRequests,
  createXmtpCatchUp,
  createXmtpCursors,
  createXmtpInbox,
  fixed,
  importHistory,
  memoryBackend,
  memoryStore,
  openDatabase,
  splitShareRows,
  startRuntime,
  XMTP_CREATE_CLIENT_TIMEOUT_MS,
  type IdentityView,
  type InboxConversation,
  type InboxMessage,
  type InboxState,
  type Split,
  type WalletIdentity,
} from "@obsidion/front-core/headless"
import {
  messagingClient,
  openInboxDriver,
  openMessaging,
  requestBroadcaster,
  type InboxInput,
  type MessagingClient,
  type MessagingPort,
  type MessagingSession,
} from "../../../src/flows/contacts/inbox"
import { sessions } from "../../../../front-core/test/engine/taskTable"

const NOW = 1_700_000_000_000
const ACCOUNT_L2 = `0x${"22".repeat(32)}`
const ALICE_XMTP = `0x${"44".repeat(20)}`
const BOB: WalletIdentity = { handle: "bob", address: ACCOUNT_L2, claimedAt: 0 }

const stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** A request from alice, sent at `sentMs` on the device's clock. */
const request = (requestId: string, sentMs: number): InboxMessage => ({
  id: `msg-${requestId}`,
  sentNs: BigInt(sentMs) * 1_000_000n,
  contentTypeId: "obsidion.xyz/payment-request:1.0",
  content: () => ({
    kind: "request",
    requestId,
    requesterTag: "alice",
    amountAtomic: "1000000",
    token: `0x${"33".repeat(32)}`,
    decimals: 6,
    networkId: "aztec-dev",
  }),
})

/** A request from alice, sent a minute after the device's clock reads. */
const aliceRequest = request("req-1", NOW + 60_000)

/** A payment-request lifecycle message, sent a minute after the device's clock reads. */
const signal = (id: string, content: Record<string, unknown>): InboxMessage => ({
  id,
  sentNs: BigInt(NOW + 60_000) * 1_000_000n,
  contentTypeId: "obsidion.xyz/payment-request:1.0",
  content: () => content,
})

/**
 * The account's client with one DM from alice. Every network call it receives, and every state the
 * inbox reports, goes onto one timeline. A wedged client never answers its conversation list.
 */
function fakeClient(
  opts: { isFirstInstallation?: boolean; messages?: InboxMessage[]; wedged?: boolean } = {},
) {
  const timeline: string[] = []
  const dm: InboxConversation = { id: "dm-alice" }
  const messages = opts.messages ?? []
  const after = async (_: InboxConversation, sentNs: number | bigint) =>
    messages.filter((m) => BigInt(m.sentNs) > BigInt(sentNs))
  const client: MessagingClient & { timeline: string[]; closed: boolean } = {
    timeline,
    closed: false,
    isFirstInstallation: opts.isFirstInstallation ?? false,
    installationId: "install-A",
    isReady: () => true,
    async listConversations() {
      timeline.push("listConversations")
      return opts.wedged ? new Promise<never>(() => {}) : [dm]
    },
    async messagesAfter(conversation, sentNs) {
      timeline.push("messagesAfter")
      return after(conversation, sentNs)
    },
    async messagesAfterLocal(conversation, sentNs) {
      timeline.push("messagesAfterLocal")
      return after(conversation, sentNs)
    },
    async syncAllConversations() {
      timeline.push("syncAllConversations")
      return { numEligible: 1, numSynced: 0 }
    },
    findConversation: async (id) => (id === dm.id ? dm : undefined),
    async subscribeAllMessages() {
      timeline.push("subscribeAllMessages")
      return () => {}
    },
    getDmPeerAddresses: async () => [ALICE_XMTP],
    async sendSyncRequest() {
      timeline.push("sendSyncRequest")
    },
    async sendSyncArchive() {
      timeline.push("sendSyncArchive")
    },
    async processSyncArchive() {
      timeline.push("processSyncArchive")
    },
    async syncAllDeviceSyncGroups() {
      timeline.push("syncAllDeviceSyncGroups")
    },
    canMessage: async (addresses) => Object.fromEntries(addresses.map((a) => [a, true])),
    async sendRequest(peer) {
      timeline.push(`sendRequest:${peer}`)
      return "sent-1"
    },
    async sendConnectBack(peer) {
      timeline.push(`sendConnectBack:${peer}`)
      return { ok: true }
    },
    close() {
      client.closed = true
    },
  }
  return client
}

type FakeClient = ReturnType<typeof fakeClient>

const identity = (value: WalletIdentity | null) => ({
  ...memoryStore<IdentityView>({ value, loaded: true, failed: false }).readonly,
  ready: Promise.resolve(),
})

/** The inbox's input over in-memory stores. */
function inputFor(client: FakeClient, overrides: Partial<InboxInput> = {}) {
  const db = openDatabase(memoryBackend())
  const input: InboxInput = {
    networkId: "aztec-dev",
    identity: identity(BOB),
    requests: createRequests({
      milestones: { reached: () => true },
      db,
      payments: memoryStore({ rows: [], deposits: [], loaded: true, failed: false }).readonly,
    }),
    contacts: createContacts({ db, now: () => NOW }),
    xmtpCursors: createXmtpCursors({ db }),
    deviceSync: true,
    historyImport: () => importHistory(client),
    verifyTag: async (tag) => (tag === "alice" ? { xmtpAddress: ALICE_XMTP } : null),
    allowNonContactRequests: () => true,
    now: () => NOW,
    ...overrides,
  }
  return { input }
}

const open = (client: FakeClient, input: InboxInput) =>
  openInboxDriver(client, new AbortController().signal, input)

describe("openInboxDriver", () => {
  it.each([
    { name: "a named account stores it, stamped no later than the device's clock", account: BOB },
    { name: "a nameless account stores nothing", account: { ...BOB, handle: undefined } },
  ])("a request delivered to $name", async ({ account }) => {
    const client = fakeClient({ messages: [aliceRequest] })
    const { input } = inputFor(client, { identity: identity(account) })

    const driver = await open(client, input)
    await driver.pollOnce()

    const stored = await input.requests.get("req-1")
    if (!account.handle) return expect(stored).toBeUndefined()
    expect(stored).toMatchObject({
      contactTag: "alice",
      direction: "incoming",
      status: "pending",
      createdAt: NOW,
      networkId: "aztec-dev",
    })
  })

  it("with non-contact requests off, a stranger's request is dropped and a split payer's reports still land on their shares", async () => {
    const split: Split = {
      createdAt: NOW,
      note: "",
      token: { address: `0x${"33".repeat(32)}`, decimals: 6, symbol: "USDC" },
      requester: { tag: "bob" },
      mineAtomic: 1_000_000n,
      shares: [
        { payer: { name: "Cleo" }, amountAtomic: 1_000_000n, state: "owed" },
        { payer: { name: "Dan" }, amountAtomic: 1_000_000n, state: "owed" },
      ],
      cancelled: false,
    }
    const [cleo, dan] = splitShareRows(split, 0, new Uint8Array(16).fill(7), "aztec-dev")
    const shown = `0x${"ab".repeat(20)}`
    const client = fakeClient({
      messages: [
        aliceRequest,
        signal("msg-paid", {
          kind: "request-paid-another-way",
          requestId: cleo!.id,
          networkId: "aztec-dev",
          method: 2,
        }),
        signal("msg-address", {
          kind: "request-deposit-address",
          requestId: dan!.id,
          networkId: "aztec-dev",
          sipaAddress: shown,
        }),
      ],
    })
    const { input } = inputFor(client, { allowNonContactRequests: () => false })
    for (const row of [cleo!, dan!]) await input.requests.addIfAbsent(row)

    const driver = await open(client, input)
    await driver.pollOnce()

    expect(await input.requests.get("req-1")).toBeUndefined()
    expect(await input.requests.get(cleo!.id)).toMatchObject({
      claimedPaid: { method: 2, at: NOW },
    })
    expect(await input.requests.get(dan!.id)).toMatchObject({ sipaAddress: shown })
  })

  it("a history import that lands after the driver is built reads every conversation again, so an older request in it shows up", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const messages = [aliceRequest]
    const client = fakeClient({ isFirstInstallation: true, messages })
    let land!: () => void
    client.processSyncArchive = () =>
      new Promise<void>((resolve) => {
        land = () => {
          messages.push(request("req-0", NOW - 60_000))
          resolve()
        }
      })
    const { input } = inputFor(client)

    const opened = open(client, input)
    await vi.advanceTimersByTimeAsync(XMTP_CREATE_CLIENT_TIMEOUT_MS)
    const driver = await opened
    await driver.pollOnce()
    expect(await input.requests.get("req-1")).toBeDefined()
    expect(await input.requests.get("req-0")).toBeUndefined()

    land()
    await vi.advanceTimersByTimeAsync(0)
    await driver.pollOnce()

    expect(await input.requests.get("req-0")).toMatchObject({
      contactTag: "alice",
      status: "pending",
    })
  })

  it("an abort during the history import throws before the driver reads", async () => {
    const client = fakeClient({ isFirstInstallation: true })
    const { input } = inputFor(client)
    const controller = new AbortController()
    controller.abort()

    await expect(openInboxDriver(client, controller.signal, input)).rejects.toMatchObject({
      code: "aborted",
    })

    expect(client.timeline).not.toContain("listConversations")
  })
})

/**
 * The account's messaging over `builds`, one fake client per build, in a Runtime: `shown` stands for
 * the page showing with the first balance read. Each catch-up state goes onto `timeline`.
 */
function messagingFor(
  builds: (() => Promise<MessagingClient>)[],
  port: Partial<MessagingPort> = {},
  over: Partial<MessagingSession> = {},
  timeline: string[] = [],
) {
  const first = fakeClient({ messages: [aliceRequest] })
  const { input } = inputFor(first, { deviceSync: false })
  const shown = memoryStore(true)
  const catchUp = createXmtpCatchUp()
  let built = 0
  const messaging = openMessaging(
    {
      supported: true,
      deriveDbKey: async () => new Uint8Array(32),
      createClient: () => builds[built++]!(),
      deviceSync: false,
      allowNonContactRequests: () => true,
      ...port,
    },
    {
      account: fixed("account", {}),
      wallet: fixed("wallet", { networkId: "aztec-dev" }),
      when: shown.readonly,
      xmtpCatchUp: {
        ...catchUp,
        set: (state: InboxState) => {
          timeline.push(`state:${state}`)
          catchUp.set(state)
        },
      },
      xmtpInbox: createXmtpInbox({ db: openDatabase(memoryBackend()) }),
      identity: input.identity,
      contacts: input.contacts,
      xmtpCursors: input.xmtpCursors,
      requests: input.requests,
      verifyTag: input.verifyTag,
      now: input.now,
      ...over,
    },
  )
  const runtime = sessions(startRuntime)
  runtime.tasks.push(...messaging.tasks)
  runtime.start()
  stops.push(() => {
    runtime.end()
    messaging.client.close()
  })
  const states = () => timeline.filter((entry) => entry.startsWith("state:"))
  return { messaging, shown, catchUp: catchUp.readonly, requests: input.requests, states }
}

describe("openMessaging", () => {
  it("runs the inbox once the client is built, and catches up", async () => {
    vi.useFakeTimers()
    const client = fakeClient({ messages: [aliceRequest] })
    const { catchUp, requests } = messagingFor([async () => client])

    await vi.advanceTimersByTimeAsync(0)

    expect(catchUp.get()).toBe("ready")
    expect(await requests.get("req-1")).toMatchObject({ contactTag: "alice", status: "pending" })
  })

  it("holds a request whose sender can't be read, and the next probe delivers it", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const client = fakeClient({ messages: [aliceRequest] })
    client.getDmPeerAddresses = vi
      .fn(client.getDmPeerAddresses)
      .mockRejectedValueOnce(new Error("offline"))
    const { catchUp, requests } = messagingFor([async () => client])

    await vi.advanceTimersByTimeAsync(4_999)
    expect(catchUp.get()).toBe("ready")
    expect(await requests.get("req-1")).toBeUndefined()

    await vi.advanceTimersByTimeAsync(1)
    expect(await requests.get("req-1")).toMatchObject({ contactTag: "alice", status: "pending" })
  })

  it("imports a fresh installation's history before the inbox reads, then publishes its own once ready", async () => {
    vi.useFakeTimers()
    const client = fakeClient({ isFirstInstallation: true })
    const { states } = messagingFor([async () => client], { deviceSync: true }, {}, client.timeline)

    await vi.advanceTimersByTimeAsync(0)

    const order = [
      "processSyncArchive",
      "sendSyncRequest",
      "listConversations",
      "state:ready",
      "sendSyncArchive",
    ].map((entry) => client.timeline.indexOf(entry))
    expect(order).not.toContain(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(states()).toEqual(["state:catching-up", "state:ready"])
  })

  it.each([
    { name: "an installation that isn't the first", deviceSync: true, publishes: true },
    { name: "a network with no history server", deviceSync: false, publishes: false },
  ])("$name imports no history", async ({ deviceSync, publishes }) => {
    vi.useFakeTimers()
    const client = fakeClient({ isFirstInstallation: !deviceSync })
    const { catchUp } = messagingFor([async () => client], { deviceSync })

    await vi.advanceTimersByTimeAsync(0)

    expect(catchUp.get()).toBe("ready")
    expect(client.timeline).not.toContain("processSyncArchive")
    expect(client.timeline).not.toContain("sendSyncRequest")
    expect(client.timeline.includes("sendSyncArchive")).toBe(publishes)
  })

  it("syncs device history only once a fresh installation's import has landed and the driver is built", async () => {
    vi.useFakeTimers()
    const client = fakeClient({ isFirstInstallation: true })
    let land = () => {}
    client.processSyncArchive = () => new Promise<void>((resolve) => (land = resolve))
    messagingFor([async () => client], { deviceSync: true })
    const syncs = () =>
      client.timeline.filter((entry) => entry === "syncAllDeviceSyncGroups").length

    await vi.advanceTimersByTimeAsync(30_000)
    expect(syncs()).toBe(1)

    land()
    await vi.advanceTimersByTimeAsync(0)
    expect(syncs()).toBe(2)
  })

  it("a history import that lands inside its bound has the inbox read each conversation from its start once", async () => {
    vi.useFakeTimers()
    const client = fakeClient({ isFirstInstallation: true, messages: [aliceRequest] })
    const from: bigint[] = []
    const { messagesAfter, messagesAfterLocal } = client
    client.messagesAfter = (conversation, sentNs) => {
      from.push(BigInt(sentNs))
      return messagesAfter(conversation, sentNs)
    }
    client.messagesAfterLocal = (conversation, sentNs) => {
      from.push(BigInt(sentNs))
      return messagesAfterLocal(conversation, sentNs)
    }
    messagingFor([async () => client], { deviceSync: true })

    await vi.advanceTimersByTimeAsync(3 * 60_000)

    expect(client.timeline).toContain("processSyncArchive")
    expect(from.length).toBeGreaterThan(2)
    expect(from.filter((sentNs) => sentNs === 0n)).toHaveLength(1)
  })

  it("reads stopped, and starts none of its Tasks, when the saved cursors don't load", async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const client = fakeClient({ messages: [aliceRequest] })
    const { states } = messagingFor(
      [async () => client],
      { deviceSync: true },
      {
        xmtpCursors: {
          load: () => Promise.reject(new Error("cursors unreadable")),
          save: async () => {},
        },
      },
      client.timeline,
    )

    await vi.advanceTimersByTimeAsync(20 * 60_000)

    expect(states()).toEqual(["state:stopped"])
    expect(client.timeline.filter((entry) => !entry.startsWith("state:"))).toEqual([])
    expect(warn).toHaveBeenCalledOnce()
  })

  it("a wedged catch-up drain still reads ready after two minutes", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const client = fakeClient({ wedged: true })
    const { states } = messagingFor([async () => client])

    await vi.advanceTimersByTimeAsync(119_000)
    expect(states()).toEqual(["state:catching-up"])

    await vi.advanceTimersByTimeAsync(1_000)
    expect(states()).toEqual(["state:catching-up", "state:ready"])
  })

  it("while shown, the inbox probes, sweeps, syncs device history and publishes its own; hiding the page stops all of it", async () => {
    vi.useFakeTimers()
    const client = fakeClient()
    const { catchUp, shown } = messagingFor([async () => client, async () => fakeClient()], {
      deviceSync: true,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(catchUp.get()).toBe("ready")
    const running = client.timeline.length

    await vi.advanceTimersByTimeAsync(20 * 60_000)
    const ran = client.timeline.slice(running)
    expect(ran).toEqual(
      expect.arrayContaining([
        "syncAllConversations",
        "messagesAfter",
        "syncAllDeviceSyncGroups",
        "sendSyncArchive",
      ]),
    )

    shown.set(false)
    await vi.advanceTimersByTimeAsync(0)
    const hidden = client.timeline.length
    await vi.advanceTimersByTimeAsync(20 * 60_000)

    expect(client.timeline.slice(hidden)).toEqual([])
  })

  it("hiding the page while the inbox catches up never reads ready or publishes, and the catch-up wait ends with it", async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const client = fakeClient({ wedged: true })
    const { shown, states } = messagingFor([async () => client, async () => fakeClient()], {
      deviceSync: true,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(states()).toEqual(["state:catching-up"])

    shown.set(false)
    await vi.advanceTimersByTimeAsync(3 * 60_000)

    expect(states()).toEqual(["state:catching-up", "state:idle"])
    expect(client.timeline).not.toContain("sendSyncArchive")
    const logged = warn.mock.calls.flat().map(String)
    expect(logged.some((line) => line.includes("catch-up drain timed out"))).toBe(false)
  })

  it("hiding the page stops the inbox and closes the client; showing it builds a new one and a fresh inbox", async () => {
    vi.useFakeTimers()
    const first = fakeClient()
    const second = fakeClient()
    const { catchUp, shown } = messagingFor([async () => first, async () => second])
    await vi.advanceTimersByTimeAsync(0)
    expect(catchUp.get()).toBe("ready")

    shown.set(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(first.closed).toBe(true)
    expect(catchUp.get()).toBe("idle")
    const stopped = first.timeline.length
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(first.timeline.slice(stopped)).toEqual([])
    expect(second.timeline).toEqual([])

    shown.set(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(catchUp.get()).toBe("ready")
    expect(second.timeline).toContain("listConversations")
  })

  it("catches up in sight only once: a new client after the page shows again refreshes unseen", async () => {
    vi.useFakeTimers()
    const { shown, states } = messagingFor([async () => fakeClient(), async () => fakeClient()])
    await vi.advanceTimersByTimeAsync(0)

    shown.set(false)
    await vi.advanceTimersByTimeAsync(0)
    shown.set(true)
    await vi.advanceTimersByTimeAsync(0)

    expect(states()).toEqual([
      "state:catching-up",
      "state:ready",
      "state:idle",
      "state:refreshing",
      "state:ready",
    ])
  })

  it("starts a failed inbox again after its backoff, and not before", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const client = fakeClient()
    let starts = 0
    Object.defineProperty(client, "isFirstInstallation", {
      get() {
        if (++starts === 1) throw new Error("installation unreadable")
        return false
      },
    })
    const { catchUp } = messagingFor([async () => client], { deviceSync: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(starts).toBe(1)
    expect(catchUp.get()).toBe("idle")

    await vi.advanceTimersByTimeAsync(4_999)
    expect(starts).toBe(1)

    await vi.advanceTimersByTimeAsync(1)
    expect(starts).toBe(2)
    expect(catchUp.get()).toBe("ready")
  })

  it("a history import that stalls ends with its run when the page hides, and the next client starts an inbox", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const first = fakeClient({ isFirstInstallation: true })
    first.processSyncArchive = () => new Promise<void>(() => {})
    const second = fakeClient()
    const { catchUp, shown } = messagingFor([async () => first, async () => second], {
      deviceSync: true,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(catchUp.get()).toBe("idle")

    shown.set(false)
    await vi.advanceTimersByTimeAsync(0)
    shown.set(true)
    await vi.advanceTimersByTimeAsync(1_000)

    expect(catchUp.get()).toBe("ready")
    expect(second.timeline).toContain("listConversations")
  })

  it.each(["syncAllDeviceSyncGroups", "sendSyncArchive", "syncAllConversations"] as const)(
    "a %s call that stalls ends with its run when the page hides, and the next client makes it",
    async (call) => {
      vi.useFakeTimers()
      const first = fakeClient()
      first[call] = () => new Promise<never>(() => {})
      const second = fakeClient()
      const { catchUp, shown } = messagingFor([async () => first, async () => second], {
        deviceSync: true,
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(catchUp.get()).toBe("ready")
      await vi.advanceTimersByTimeAsync(5_000)

      shown.set(false)
      await vi.advanceTimersByTimeAsync(0)
      shown.set(true)
      await vi.advanceTimersByTimeAsync(5_000)

      expect(second.timeline).toContain(call)
    },
  )

  it("a history import that stalls past its bound is logged, and the inbox starts without it", async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const client = fakeClient({ isFirstInstallation: true, messages: [aliceRequest] })
    client.processSyncArchive = () => new Promise<void>(() => {})
    const { catchUp, requests } = messagingFor([async () => client], { deviceSync: true })

    await vi.advanceTimersByTimeAsync(XMTP_CREATE_CLIENT_TIMEOUT_MS - 1)
    expect(client.timeline).not.toContain("listConversations")

    await vi.advanceTimersByTimeAsync(1)
    expect(catchUp.get()).toBe("ready")
    expect(await requests.get("req-1")).toMatchObject({ contactTag: "alice", status: "pending" })
    expect(warn.mock.calls.some(([tag]) => tag === "[messaging.failed]")).toBe(true)
  })

  it("a request sent while the client builds goes once it is built", async () => {
    vi.useFakeTimers()
    const client = fakeClient()
    let build!: () => void
    const building = new Promise<MessagingClient>((resolve) => (build = () => resolve(client)))
    const { messaging } = messagingFor([() => building])
    await vi.advanceTimersByTimeAsync(0)

    const status = requestBroadcaster({ xmtpClient: messaging.client })!.signalDeclined({
      recipientXmtpAddress: ALICE_XMTP,
      requestId: `0x${"01".repeat(32)}`,
      networkId: "aztec-dev",
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(client.timeline).not.toContain(`sendRequest:${ALICE_XMTP}`)

    build()
    expect(await status).toMatchObject({ status: "sent" })
    expect(client.timeline).toContain(`sendRequest:${ALICE_XMTP}`)
  })

  it.each([
    { name: "a session that runs no messaging", code: "messaging.unsupported", messaging: false },
    {
      name: "a browser that cannot run the client",
      code: "messaging.unsupported",
      supported: false,
    },
    { name: "a client whose build fails", code: "messaging.failed", fails: true },
  ])(
    "a send in $name fails with $code",
    async ({ code, messaging = true, supported = true, fails }) => {
      vi.useFakeTimers()
      vi.spyOn(console, "warn").mockImplementation(() => {})
      const built = messagingFor(
        [async () => (fails ? Promise.reject(new Error("network")) : fakeClient())],
        { supported },
      )
      await vi.advanceTimersByTimeAsync(0)
      const session = { xmtpClient: messaging ? built.messaging.client : null }

      await expect(messagingClient(session)).rejects.toMatchObject({ code })
      expect(requestBroadcaster(session) === null).toBe(!messaging)
    },
  )
})
