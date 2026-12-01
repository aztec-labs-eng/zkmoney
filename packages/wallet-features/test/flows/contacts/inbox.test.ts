/**
 * The account's XMTP inbox over a leader client: a fresh installation's history import, the
 * catch-up gate, a received request's row, and what stopping the inbox leaves running. The client
 * is an in-memory fake of the inbox port; the stores are the real ones over memory.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  createContacts,
  createRequests,
  createXmtpCursors,
  memoryBackend,
  memoryStore,
  openDatabase,
  type IdentityView,
  type InboxConversation,
  type InboxMessage,
  type WalletIdentity,
} from "@obsidion/front-core/headless"
import {
  startInbox,
  startInboxClient,
  type InboxClient,
  type InboxInput,
} from "../../../src/flows/contacts/inbox"

const NOW = 1_700_000_000_000
const ACCOUNT_L2 = `0x${"22".repeat(32)}`
const ALICE_XMTP = `0x${"44".repeat(20)}`
const BOB: WalletIdentity = { handle: "bob", address: ACCOUNT_L2, claimedAt: 0 }

const stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  vi.useRealTimers()
})

/** A request from alice, sent a minute after the device's clock reads. */
const aliceRequest: InboxMessage = {
  id: "msg-1",
  sentNs: BigInt(NOW + 60_000) * 1_000_000n,
  contentTypeId: "obsidion.xyz/payment-request:1.0",
  content: () => ({
    kind: "request",
    requestId: "req-1",
    requesterTag: "alice",
    amountAtomic: "1000000",
    token: `0x${"33".repeat(32)}`,
    decimals: 6,
    networkId: "aztec-dev",
  }),
}

/**
 * The leader client with one DM from alice. Every network call it receives, and every state the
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
  const client: InboxClient & { timeline: string[]; closed: boolean } = {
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

/** The inbox's input over in-memory stores; `ready` resolves once the inbox reads "ready". */
function inputFor(client: FakeClient, overrides: Partial<InboxInput> = {}) {
  const db = openDatabase(memoryBackend())
  let markReady!: () => void
  const ready = new Promise<void>((resolve) => (markReady = resolve))
  const input: InboxInput = {
    networkId: "aztec-dev",
    identity: identity(BOB),
    requests: createRequests({
      db,
      payments: memoryStore({ rows: [], deposits: [], loaded: true, failed: false }).readonly,
    }),
    contacts: createContacts({ db, now: () => NOW }),
    xmtpCursors: createXmtpCursors({ db }),
    deviceSync: true,
    verifyTag: async (tag) => (tag === "alice" ? { xmtpAddress: ALICE_XMTP } : null),
    allowNonContactRequests: () => true,
    onState: (state) => {
      client.timeline.push(`state:${state}`)
      if (state === "ready") markReady()
    },
    now: () => NOW,
    ...overrides,
  }
  return { input, ready }
}

async function start(client: FakeClient, input: InboxInput) {
  const inbox = await startInbox(client, new AbortController().signal, input)
  stops.push(() => inbox.close())
  return inbox
}

const states = (client: FakeClient) => client.timeline.filter((entry) => entry.startsWith("state:"))

describe("startInbox", () => {
  it("imports a fresh installation's history before the driver reads, then publishes its own once ready", async () => {
    const client = fakeClient({ isFirstInstallation: true })
    const { input, ready } = inputFor(client)

    await start(client, input)
    await ready

    const order = [
      "processSyncArchive",
      "sendSyncRequest",
      "state:catching-up",
      "listConversations",
      "state:ready",
      "sendSyncArchive",
    ].map((entry) => client.timeline.indexOf(entry))
    expect(order).not.toContain(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it.each([
    { name: "an installation that isn't the first", deviceSync: true, publishes: true },
    { name: "a network with no history server", deviceSync: false, publishes: false },
  ])("$name imports no history", async ({ deviceSync, publishes }) => {
    const client = fakeClient({ isFirstInstallation: !deviceSync })
    const { input, ready } = inputFor(client, { deviceSync })

    await start(client, input)
    await ready

    expect(client.timeline).not.toContain("processSyncArchive")
    expect(client.timeline).not.toContain("sendSyncRequest")
    expect(client.timeline.includes("sendSyncArchive")).toBe(publishes)
  })

  it.each([
    { name: "a named account stores it, stamped no later than the device's clock", account: BOB },
    { name: "a nameless account stores nothing", account: { ...BOB, handle: undefined } },
  ])("a request delivered to $name", async ({ account }) => {
    const client = fakeClient({ messages: [aliceRequest] })
    const { input, ready } = inputFor(client, { identity: identity(account) })

    await start(client, input)
    await ready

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

  it("an abort during the history import throws before the driver reads", async () => {
    const client = fakeClient({ isFirstInstallation: true })
    const { input } = inputFor(client)
    const controller = new AbortController()
    controller.abort()

    await expect(startInbox(client, controller.signal, input)).rejects.toThrow("abandoned")

    expect(client.timeline).not.toContain("listConversations")
    expect(states(client)).toEqual([])
  })

  it("an abort while the driver starts reads idle, stops its loops, closes the client and throws", async () => {
    vi.useFakeTimers()
    const client = fakeClient()
    const { input } = inputFor(client)
    const controller = new AbortController()
    controller.abort()

    await expect(startInbox(client, controller.signal, input)).rejects.toThrow("abandoned")
    await vi.advanceTimersByTimeAsync(0)
    const stopped = client.timeline.length
    await vi.advanceTimersByTimeAsync(20 * 60_000)

    expect(states(client)).toEqual(["state:catching-up", "state:idle"])
    expect(client.timeline.slice(stopped)).toEqual([])
    expect(client.closed).toBe(true)
  })

  it("an abandoned start stops only its own driver, and a later inbox reads its own client", async () => {
    vi.useFakeTimers()
    const first = fakeClient()
    const second = fakeClient()
    const { input } = inputFor(first, { deviceSync: false })
    let release!: () => void
    const loaded = new Promise<void>((resolve) => (release = resolve))
    const controller = new AbortController()

    const abandoned = startInbox(first, controller.signal, {
      ...input,
      xmtpCursors: {
        load: () => loaded.then(() => input.xmtpCursors.load()),
        save: (map) => input.xmtpCursors.save(map),
      },
    })
    const later = start(second, inputFor(second, { deviceSync: false }).input)
    controller.abort()
    release()
    await expect(abandoned).rejects.toThrow("abandoned")
    await later
    await vi.advanceTimersByTimeAsync(0)
    const firstCalls = first.timeline.length
    const secondCalls = second.timeline.length
    await vi.advanceTimersByTimeAsync(20 * 60_000)

    expect(first.timeline.slice(firstCalls)).toEqual([])
    expect(second.timeline.slice(secondCalls)).toContain("syncAllConversations")
  })

  it("a wedged catch-up drain still reads ready after two minutes", async () => {
    vi.useFakeTimers()
    const client = fakeClient({ wedged: true })
    const { input } = inputFor(client)

    await start(client, input)
    await vi.advanceTimersByTimeAsync(119_000)
    expect(states(client)).toEqual(["state:catching-up"])

    await vi.advanceTimersByTimeAsync(1_000)
    expect(states(client)).toEqual(["state:catching-up", "state:ready"])
  })

  it("closing before the catch-up completes never reads ready or publishes", async () => {
    vi.useFakeTimers()
    const client = fakeClient({ wedged: true })
    const { input } = inputFor(client)

    const inbox = await start(client, input)
    inbox.close()
    await vi.advanceTimersByTimeAsync(3 * 60_000)

    expect(states(client)).toEqual(["state:catching-up", "state:idle"])
    expect(client.timeline).not.toContain("sendSyncArchive")
    expect(client.closed).toBe(true)
  })

  it("closing stops every loop it started", async () => {
    vi.useFakeTimers()
    const client = fakeClient()
    const { input } = inputFor(client)

    const inbox = await start(client, input)
    await vi.advanceTimersByTimeAsync(0)
    expect(states(client)).toEqual(["state:catching-up", "state:ready"])
    const running = client.timeline.length
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(client.timeline.slice(running)).toEqual(
      expect.arrayContaining([
        "syncAllConversations",
        "syncAllDeviceSyncGroups",
        "sendSyncArchive",
      ]),
    )

    inbox.close()
    const closed = client.timeline.length
    await vi.advanceTimersByTimeAsync(20 * 60_000)

    expect(client.timeline.slice(closed)).toEqual([])
    expect(client.closed).toBe(true)
  })
})

describe("startInboxClient", () => {
  it("names the client the sender before its inbox starts, and no sender once it closes", async () => {
    const client = fakeClient()
    const { input, ready } = inputFor(client)
    const onSender = (sender: FakeClient | null) =>
      client.timeline.push(sender ? "sender:client" : "sender:none")
    const inbox = await startInboxClient(async () => client, new AbortController().signal, {
      ...input,
      onSender,
    })
    await ready
    expect(client.timeline.slice(0, 2)).toEqual(["sender:client", "state:catching-up"])
    inbox.close()
    expect(client.timeline.at(-2)).toBe("sender:none")
    expect(client.closed).toBe(true)
  })

  it("closes a client built after its build was given up, and names no sender", async () => {
    const client = fakeClient()
    const { input } = inputFor(client)
    const abort = new AbortController()
    const onSender = vi.fn()
    const started = startInboxClient(
      async () => {
        abort.abort()
        return client
      },
      abort.signal,
      { ...input, onSender },
    )
    await expect(started).rejects.toMatchObject({ code: "aborted" })
    expect(client.closed).toBe(true)
    expect(onSender).not.toHaveBeenCalled()
  })

  it("takes the sender back and closes the client when its inbox fails to start", async () => {
    const client = fakeClient({ isFirstInstallation: true })
    const { input } = inputFor(client)
    const abort = new AbortController()
    const senders: (FakeClient | null)[] = []
    // An abort during the history import fails the inbox's start.
    client.sendSyncRequest = async () => abort.abort()
    client.syncAllDeviceSyncGroups = async () => abort.abort()
    const started = startInboxClient(async () => client, abort.signal, {
      ...input,
      onSender: (sender) => senders.push(sender),
    })
    await expect(started).rejects.toThrow()
    expect(senders).toEqual([client, null])
    expect(client.closed).toBe(true)
  })
})
