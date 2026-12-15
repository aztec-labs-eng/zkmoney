// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createClock,
  createXmtpInbox,
  deriveBootstrapKey,
  memoryBackend,
  openDatabase,
  type FieldLike,
  type XmtpInbox,
} from "@obsidion/front-core"
import { Fr } from "@aztec-labs/aztec.js/fields"

const {
  build,
  constructed,
  create,
  createBackend,
  deleteFile,
  fetchInboxStates,
  fetchKeyPackageStatuses,
  getInboxIdForIdentifier,
  opfsClose,
  opfsInit,
  revokeInstallations,
} = vi.hoisted(() => ({
  build: vi.fn(),
  constructed: [] as { close: () => void }[],
  create: vi.fn(),
  createBackend: vi.fn(),
  deleteFile: vi.fn(),
  fetchInboxStates: vi.fn(),
  fetchKeyPackageStatuses: vi.fn(),
  getInboxIdForIdentifier: vi.fn(),
  opfsClose: vi.fn(),
  opfsInit: vi.fn(),
  revokeInstallations: vi.fn(),
}))

/**
 * A warm start constructs a client and initializes it. `build` stands for that pair: once it
 * resolves, the constructed client takes on the fake it returned. A client with no database is the
 * one that reads key package statuses.
 */
function FakeClient(options: { dbPath?: string | null }) {
  const client = {
    close: vi.fn(),
    async init(identifier: unknown) {
      const reader = options.dbPath === null
      Object.assign(client, reader ? { fetchKeyPackageStatuses } : await build(identifier, options))
    },
  }
  constructed.push(client)
  return client
}

function FakeOpfs() {
  return { init: opfsInit, deleteFile, close: opfsClose }
}

vi.mock("@xmtp/browser-sdk", () => ({
  Client: Object.assign(FakeClient, { create, fetchInboxStates, revokeInstallations }),
  createBackend,
  getInboxIdForIdentifier,
  ConsentState: { Allowed: 0, Denied: 1, Unknown: 2 },
  IdentifierKind: { Ethereum: 0 },
  LogLevel: { Off: "off" },
  SortDirection: { Ascending: 0 },
  Opfs: FakeOpfs,
}))

import { WebXmtpClient, XMTP_BUILD_RETRY_MS } from "../../../src/platform/xmtp/WebXmtpClient"

const MSK = new Fr(0x1d2e6d495f21b28eb37e21e0dbbbd45dc18ed2eb2785be076d1c1d18c9c0efbbn)
const MSK_B = new Fr(2n)
const BOOTSTRAP_ADDRESS = deriveBootstrapKey(MSK).address
const BACKEND = { kind: "backend" }
const INBOX_ID = "inbox-full"
/** Where an older build kept the inbox's revoke stamp; the inbox store carries it. */
const REVOKED_AT_KEY = `xmtp.v2.revokedAt.${INBOX_ID}`

const CAP_ERROR = new Error(
  "Cannot register a new installation because the InboxID 81e13de9204a0 has already registered 10/10 installations. Please revoke existing installations first.",
)

/** The account's XMTP inbox store over a memory database holding `legacy` keys. */
function memoryInbox(legacy: Record<string, string> = {}): XmtpInbox {
  return createXmtpInbox({ db: openDatabase(memoryBackend(new Map(Object.entries(legacy)))) })
}

/** An inbox store that built `inboxId` for this account's identity. */
async function builtInbox(inboxId: string): Promise<XmtpInbox> {
  const inbox = memoryInbox()
  await inbox.markBuilt(BOOTSTRAP_ADDRESS, inboxId)
  return inbox
}

const stamped = async (inbox: XmtpInbox) => (await inbox.revokedAtMs(INBOX_ID)) !== undefined

const OWN_INSTALLATION = "inst-own"

interface FakeClientOptions {
  inboxId?: string
  registered?: boolean
  /** Whether the network lists this client's installation in its inbox. */
  listed?: boolean
  fetchInboxState?: () => Promise<unknown>
  register?: () => Promise<void>
  close?: () => void
}

function fakeClient(overrides: FakeClientOptions = {}) {
  const inboxId = "inboxId" in overrides ? overrides.inboxId : "inbox-fresh"
  const listed = overrides.listed ?? true
  return {
    inboxId,
    installationId: OWN_INSTALLATION,
    isRegistered: vi.fn(async () => overrides.registered ?? true),
    preferences: {
      fetchInboxState: vi.fn(
        overrides.fetchInboxState ??
          (async () => ({
            inboxId,
            installations: [{ id: listed ? OWN_INSTALLATION : "inst-other" }],
          })),
      ),
    },
    register: vi.fn(overrides.register ?? (async () => {})),
    close: vi.fn(overrides.close ?? (() => {})),
  }
}

/**
 * `count` installations, created in index order, so index 0 is the oldest. Each one last uploaded
 * a key package after it was created, and `idle` longest ago.
 */
function installations(count: number, idle = 0) {
  return Array.from({ length: count }, (_, i) => ({
    id: `inst-${i}`,
    bytes: Uint8Array.of(i),
    clientTimestampNs: BigInt(100 + i) * 1_000_000_000n,
    lastActive: (i === idle ? 500n : 1_000n + BigInt(i)) as bigint | undefined,
  }))
}

/** Put the account's inbox on the network with the given installations and their key packages. */
function inboxWith(list: ReturnType<typeof installations>) {
  getInboxIdForIdentifier.mockResolvedValue(INBOX_ID)
  fetchInboxStates.mockResolvedValue([{ inboxId: INBOX_ID, installations: list }])
  const statuses = new Map()
  for (const { id, lastActive } of list) {
    if (lastActive !== undefined)
      statuses.set(id, { lifetime: { notBefore: lastActive, notAfter: lastActive + 7_257_600n } })
  }
  fetchKeyPackageStatuses.mockResolvedValue(statuses)
}

/** A page clock over the test's timers, an hour behind the system's, so a stamp read off `Date.now` shows. */
const pageNow = () => Date.now() - 60 * 60_000
const clock = { now: pageNow, seconds: createClock(1_000, pageNow) }

async function createWith(inbox: XmtpInbox, msk: FieldLike = MSK, signal?: AbortSignal) {
  return WebXmtpClient.create({
    msk,
    dbEncryptionKey: new Uint8Array(32),
    env: "local",
    inbox,
    clock,
    signal,
  })
}

/** Runs a cold start on fake timers so the cap-check backoff elapses instantly. */
async function createThroughBackoff(inbox: XmtpInbox, signal?: AbortSignal) {
  vi.useFakeTimers()
  try {
    const pending = createWith(inbox, MSK, signal)
    pending.catch(() => {})
    await vi.runAllTimersAsync()
    return await pending
  } finally {
    vi.useRealTimers()
  }
}

function expectNoCapCheck() {
  expect(createBackend).not.toHaveBeenCalled()
  expect(fetchInboxStates).not.toHaveBeenCalled()
  expect(revokeInstallations).not.toHaveBeenCalled()
}

beforeEach(() => {
  for (const mock of [
    build,
    create,
    createBackend,
    deleteFile,
    fetchInboxStates,
    fetchKeyPackageStatuses,
    getInboxIdForIdentifier,
    opfsClose,
    opfsInit,
    revokeInstallations,
  ]) {
    mock.mockReset()
  }
  constructed.length = 0
  createBackend.mockResolvedValue(BACKEND)
  getInboxIdForIdentifier.mockResolvedValue(undefined)
  fetchInboxStates.mockResolvedValue([])
  fetchKeyPackageStatuses.mockResolvedValue(new Map())
  opfsInit.mockResolvedValue(undefined)
  deleteFile.mockResolvedValue(true)
  revokeInstallations.mockResolvedValue(undefined)
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("WebXmtpClient warm-start registration guard", () => {
  it("cold-starts via Client.create when no inboxId is cached for this account", async () => {
    const storage = memoryInbox()
    const fresh = fakeClient()
    create.mockResolvedValue(fresh)
    const client = await createWith(storage)
    expect(create).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ disableAutoRegister: true }),
    )
    expect(fresh.register).toHaveBeenCalledTimes(1)
    expect(build).not.toHaveBeenCalled()
    expect(client.isFirstInstallation).toBe(true)
    expect(await storage.built(BOOTSTRAP_ADDRESS)).toBe(true)
    client.close()
    expect(fresh.close).toHaveBeenCalledTimes(1)
  })

  it("warm-starts via Client.build when this account's cached client is registered", async () => {
    const storage = await builtInbox("inbox-cached")
    const cached = fakeClient({ inboxId: "inbox-cached" })
    build.mockResolvedValue(cached)
    const client = await createWith(storage)
    expect(build).toHaveBeenCalledTimes(1)
    expect(create).not.toHaveBeenCalled()
    expect(cached.register).not.toHaveBeenCalled()
    expectNoCapCheck()
    expect(client.isFirstInstallation).toBe(false)
  })

  it("warm-starts after an older build, from the cached inboxId it carries", async () => {
    const storage = memoryInbox({
      [`xmtp.v2.inboxId.${BOOTSTRAP_ADDRESS.toLowerCase()}`]: "inbox-cached",
    })
    build.mockResolvedValue(fakeClient({ inboxId: "inbox-cached" }))
    inboxWith(installations(10))
    const client = await createWith(storage)
    expect(build).toHaveBeenCalledTimes(1)
    expect(create).not.toHaveBeenCalled()
    expectNoCapCheck()
    expect(client.isFirstInstallation).toBe(false)
  })

  it("does not warm-start from another account's cached inboxId", async () => {
    const storage = await builtInbox("inbox-a")
    create.mockResolvedValue(fakeClient({ inboxId: "inbox-b" }))
    const client = await createWith(storage, MSK_B)
    expect(build).not.toHaveBeenCalled()
    expect(create).toHaveBeenCalledTimes(1)
    expect(client.isFirstInstallation).toBe(true)
    expect(await storage.built(BOOTSTRAP_ADDRESS)).toBe(true)
    expect(await storage.built(deriveBootstrapKey(MSK_B).address)).toBe(true)
  })

  it("falls back to Client.create when the warm-started client is unregistered", async () => {
    const storage = await builtInbox("inbox-stale")
    const unregistered = fakeClient({ inboxId: "inbox-stale", registered: false })
    build.mockResolvedValue(unregistered)
    create.mockResolvedValue(fakeClient({ inboxId: "inbox-new" }))
    const client = await createWith(storage)
    expect(unregistered.close).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledTimes(1)
    expect(client.isFirstInstallation).toBe(true)
    expect(await storage.built(BOOTSTRAP_ADDRESS)).toBe(true)
  })

  it("retries a build that throws, closing the failed one, and warm-starts once it opens", async () => {
    const storage = await builtInbox("inbox-cached")
    const cached = fakeClient({ inboxId: "inbox-cached" })
    build.mockRejectedValueOnce(new Error("database busy")).mockResolvedValue(cached)
    vi.useFakeTimers({ now: 1_700_000_000_500 })
    let client: WebXmtpClient
    try {
      const pending = createWith(storage)
      await vi.advanceTimersByTimeAsync(0)
      expect(build).toHaveBeenCalledTimes(1)
      // The 1 s wait ends on the page clock's first whole second past it.
      await vi.advanceTimersByTimeAsync(1_499)
      expect(build).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      client = await pending
    } finally {
      vi.useRealTimers()
    }
    expect(build).toHaveBeenCalledTimes(2)
    expect(constructed[0].close).toHaveBeenCalledTimes(1)
    expect(create).not.toHaveBeenCalled()
    expectNoCapCheck()
    expect(client.isFirstInstallation).toBe(false)
  })

  it("cold-starts once every build throws, freeing a slot in a full inbox", async () => {
    build.mockRejectedValue(CAP_ERROR)
    create.mockResolvedValue(fakeClient({ inboxId: INBOX_ID }))
    inboxWith(installations(10))
    const client = await createThroughBackoff(await builtInbox(INBOX_ID))
    expect(build).toHaveBeenCalledTimes(XMTP_BUILD_RETRY_MS.length + 1)
    for (const failed of constructed) expect(failed.close).toHaveBeenCalledTimes(1)
    expect(revokeInstallations).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledTimes(1)
    expect(client.isFirstInstallation).toBe(true)
  })
})

describe("WebXmtpClient revoked installation", () => {
  const DB_PATH = `xmtp-local-${INBOX_ID}.db3`

  it("deletes the database of an installation the network no longer lists and registers anew", async () => {
    const revoked = fakeClient({ inboxId: INBOX_ID, listed: false })
    build.mockResolvedValue(revoked)
    const fresh = fakeClient({ inboxId: INBOX_ID })
    create.mockResolvedValue(fresh)
    inboxWith(installations(10))
    const client = await createWith(await builtInbox(INBOX_ID))
    expect(revoked.close).toHaveBeenCalledTimes(1)
    expect(deleteFile).toHaveBeenCalledWith(DB_PATH)
    expect(opfsClose).toHaveBeenCalledTimes(1)
    expect(revoked.close.mock.invocationCallOrder[0]).toBeLessThan(
      deleteFile.mock.invocationCallOrder[0]!,
    )
    expect(deleteFile.mock.invocationCallOrder[0]).toBeLessThan(create.mock.invocationCallOrder[0]!)
    expect(revokeInstallations).toHaveBeenCalledTimes(1)
    expect(fresh.register).toHaveBeenCalledTimes(1)
    expect(client.isFirstInstallation).toBe(true)
  })

  it("fails the start and keeps the database when the network cannot list the inbox", async () => {
    const err = new Error("network down")
    const cached = fakeClient({ inboxId: INBOX_ID, fetchInboxState: () => Promise.reject(err) })
    build.mockResolvedValue(cached)
    await expect(createWith(await builtInbox(INBOX_ID))).rejects.toBe(err)
    expect(cached.close).toHaveBeenCalledTimes(1)
    expect(deleteFile).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it("deletes the database once the closed client lets go of it", async () => {
    build.mockResolvedValue(fakeClient({ inboxId: INBOX_ID, listed: false }))
    create.mockResolvedValue(fakeClient({ inboxId: INBOX_ID }))
    opfsInit.mockRejectedValueOnce(new Error("pool busy")).mockResolvedValue(undefined)
    const client = await createThroughBackoff(await builtInbox(INBOX_ID))
    expect(opfsInit).toHaveBeenCalledTimes(2)
    expect(opfsClose).toHaveBeenCalledTimes(2)
    expect(deleteFile).toHaveBeenCalledTimes(1)
    expect(client.isFirstInstallation).toBe(true)
  })

  it("never registers over a database it could not delete", async () => {
    build.mockResolvedValue(fakeClient({ inboxId: INBOX_ID, listed: false }))
    opfsInit.mockRejectedValue(new Error("pool busy"))
    await expect(createThroughBackoff(await builtInbox(INBOX_ID))).rejects.toMatchObject({
      code: "messaging.failed",
    })
    expect(opfsInit).toHaveBeenCalledTimes(XMTP_BUILD_RETRY_MS.length + 1)
    expect(create).not.toHaveBeenCalled()
    expectNoCapCheck()
  })

  it("never registers when the database is not at the path it deletes", async () => {
    build.mockResolvedValue(fakeClient({ inboxId: INBOX_ID, listed: false }))
    deleteFile.mockResolvedValue(false)
    await expect(createWith(await builtInbox(INBOX_ID))).rejects.toMatchObject({
      code: "invariant",
    })
    expect(create).not.toHaveBeenCalled()
    expectNoCapCheck()
  })

  it("keeps the database when abandoned during the check", async () => {
    const ac = new AbortController()
    const revoked = fakeClient({
      inboxId: INBOX_ID,
      fetchInboxState: async () => {
        ac.abort()
        return { inboxId: INBOX_ID, installations: [] }
      },
    })
    build.mockResolvedValue(revoked)
    await expect(createWith(await builtInbox(INBOX_ID), MSK, ac.signal)).rejects.toThrow(
      "abandoned",
    )
    expect(revoked.close).toHaveBeenCalledTimes(1)
    expect(deleteFile).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })
})

describe("WebXmtpClient cold-start registration failure", () => {
  it("closes the client and rethrows the registration error", async () => {
    const err = new Error("network down")
    const failed = fakeClient({ register: async () => Promise.reject(err) })
    create.mockResolvedValue(failed)
    await expect(createWith(memoryInbox())).rejects.toBe(err)
    expect(failed.close).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledTimes(1)
  })

  it("keeps the registration error when close itself throws", async () => {
    const err = new Error("network down")
    const failed = fakeClient({
      register: async () => Promise.reject(err),
      close: () => {
        throw new Error("close failed")
      },
    })
    create.mockResolvedValue(failed)
    await expect(createWith(memoryInbox())).rejects.toBe(err)
  })
})

describe("WebXmtpClient installation cap preflight", () => {
  it("revokes the least recently active of ten installations before building the client", async () => {
    const storage = memoryInbox()
    const fresh = fakeClient({ inboxId: INBOX_ID })
    create.mockResolvedValue(fresh)
    inboxWith(installations(10, 6))
    let reservedBeforeRevoke = false
    revokeInstallations.mockImplementation(async () => {
      reservedBeforeRevoke = await stamped(storage)
    })

    const client = await createWith(storage)

    expect(reservedBeforeRevoke).toBe(true)
    expect(console.warn).not.toHaveBeenCalledWith("[messaging.failed]", expect.anything())
    expect(createBackend).toHaveBeenCalledWith({ env: "local" })
    expect(getInboxIdForIdentifier).toHaveBeenCalledWith(
      BACKEND,
      expect.objectContaining({ identifier: BOOTSTRAP_ADDRESS }),
    )
    expect(fetchInboxStates).toHaveBeenCalledWith([INBOX_ID], BACKEND)
    expect(revokeInstallations).toHaveBeenCalledTimes(1)
    const [signer, inboxId, ids, backend] = revokeInstallations.mock.calls[0]!
    expect(signer.getIdentifier().identifier).toBe(BOOTSTRAP_ADDRESS)
    expect(inboxId).toBe(INBOX_ID)
    expect(ids).toEqual([Uint8Array.of(6)])
    expect(backend).toBe(BACKEND)
    expect(constructed).toHaveLength(1)
    expect(constructed[0]!.close).toHaveBeenCalledTimes(1)
    expect(revokeInstallations.mock.invocationCallOrder[0]).toBeLessThan(
      create.mock.invocationCallOrder[0]!,
    )
    expect(create).toHaveBeenCalledTimes(1)
    expect(fresh.register).toHaveBeenCalledTimes(1)
    expect(client.isFirstInstallation).toBe(true)
    expect(await storage.built(BOOTSTRAP_ADDRESS)).toBe(true)
    expect(await stamped(storage)).toBe(true)
  })

  it("waits for the revoke to settle before building", async () => {
    create.mockResolvedValue(fakeClient())
    inboxWith(installations(10))
    let settleRevoke: (() => void) | undefined
    revokeInstallations.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          settleRevoke = resolve
        }),
    )
    const pending = createWith(memoryInbox())
    await new Promise((r) => setTimeout(r, 0))
    expect(revokeInstallations).toHaveBeenCalledTimes(1)
    expect(create).not.toHaveBeenCalled()
    settleRevoke!()
    await pending
    expect(create).toHaveBeenCalledTimes(1)
  })

  it("treats an installation with no key package as the least recently active", async () => {
    create.mockResolvedValue(fakeClient())
    const list = installations(10, 0)
    list[3]!.lastActive = undefined
    inboxWith(list)
    await createWith(memoryInbox())
    expect(revokeInstallations.mock.calls[0]![2]).toEqual([Uint8Array.of(3)])
  })

  it("revokes nothing when the key package statuses cannot be read", async () => {
    create.mockResolvedValue(fakeClient())
    inboxWith(installations(10))
    fetchKeyPackageStatuses.mockRejectedValue(new Error("network down"))
    const storage = memoryInbox()
    await createThroughBackoff(storage)
    expect(revokeInstallations).not.toHaveBeenCalled()
    expect(await stamped(storage)).toBe(false)
    for (const reader of constructed) expect(reader.close).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledTimes(1)
  })

  it("does not revoke when the inbox is below the cap", async () => {
    create.mockResolvedValue(fakeClient())
    inboxWith(installations(9))
    await createWith(memoryInbox())
    expect(revokeInstallations).not.toHaveBeenCalled()
    expect(create).toHaveBeenCalledTimes(1)
  })

  it("does not revoke above the cap, where one revoke would not free a slot", async () => {
    create.mockResolvedValue(fakeClient())
    inboxWith(installations(11))
    await createWith(memoryInbox())
    expect(revokeInstallations).not.toHaveBeenCalled()
    expect(create).toHaveBeenCalledTimes(1)
  })

  it("skips the check for an identity that has no inbox yet", async () => {
    create.mockResolvedValue(fakeClient())
    await createWith(memoryInbox())
    expect(getInboxIdForIdentifier).toHaveBeenCalledTimes(1)
    expect(fetchInboxStates).not.toHaveBeenCalled()
    expect(revokeInstallations).not.toHaveBeenCalled()
    expect(create).toHaveBeenCalledTimes(1)
  })

  it("does not revoke again within the cooldown", async () => {
    create.mockResolvedValue(fakeClient())
    inboxWith(installations(10))
    const storage = memoryInbox({ [REVOKED_AT_KEY]: String(pageNow() - 60_000) })
    await createWith(storage)
    expect(revokeInstallations).not.toHaveBeenCalled()
    expect(create).toHaveBeenCalledTimes(1)
  })

  it("revokes again once the cooldown has passed", async () => {
    create.mockResolvedValue(fakeClient())
    inboxWith(installations(10, 2))
    const storage = memoryInbox({ [REVOKED_AT_KEY]: String(pageNow() - 11 * 60_000) })
    await createWith(storage)
    expect(revokeInstallations.mock.calls[0]![2]).toEqual([Uint8Array.of(2)])
    const stamp = await storage.revokedAtMs(INBOX_ID)
    expect(stamp).toBeGreaterThan(pageNow() - 5_000)
    expect(stamp).toBeLessThanOrEqual(pageNow())
  })

  it("ignores a revoke marker that is unreadable or in the future", async () => {
    create.mockResolvedValue(fakeClient())
    inboxWith(installations(10))
    await createWith(memoryInbox({ [REVOKED_AT_KEY]: "Infinity" }))
    await createWith(memoryInbox({ [REVOKED_AT_KEY]: String(pageNow() + 60 * 60_000) }))
    await createWith(memoryInbox({ [REVOKED_AT_KEY]: "not a number" }))
    expect(revokeInstallations).toHaveBeenCalledTimes(3)
  })

  it("backs off on the page clock before retrying the check", async () => {
    create.mockResolvedValue(fakeClient())
    createBackend.mockRejectedValue(new Error("offline"))
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    try {
      const pending = createWith(memoryInbox())
      await vi.advanceTimersByTimeAsync(0)
      expect(createBackend).toHaveBeenCalledTimes(1)
      // The 500 ms backoff ends on the clock's next whole second.
      await vi.advanceTimersByTimeAsync(999)
      expect(createBackend).toHaveBeenCalledTimes(1)
      expect(create).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(createBackend).toHaveBeenCalledTimes(2)
      await vi.runAllTimersAsync()
      await pending
    } finally {
      vi.useRealTimers()
    }
  })

  it("builds the client anyway when the backend cannot be created", async () => {
    create.mockResolvedValue(fakeClient())
    createBackend.mockRejectedValue(new Error("offline"))
    await createThroughBackoff(memoryInbox())
    expect(createBackend).toHaveBeenCalledTimes(3)
    expect(create).toHaveBeenCalledTimes(1)
    expect(revokeInstallations).not.toHaveBeenCalled()
    expect(console.warn).toHaveBeenCalledTimes(3)
    expect(console.warn).toHaveBeenCalledWith("[messaging.failed]", expect.any(Error))
  })

  it("builds the client anyway when the revoke keeps failing, releasing the cooldown", async () => {
    create.mockResolvedValue(fakeClient())
    inboxWith(installations(10))
    revokeInstallations.mockRejectedValue(new Error("signature rejected"))
    const storage = memoryInbox()
    await createThroughBackoff(storage)
    expect(revokeInstallations).toHaveBeenCalledTimes(3)
    expect(create).toHaveBeenCalledTimes(1)
    expect(await stamped(storage)).toBe(false)
  })

  it("skips the retry revoke when the failed one had landed", async () => {
    create.mockResolvedValue(fakeClient())
    getInboxIdForIdentifier.mockResolvedValue(INBOX_ID)
    fetchInboxStates
      .mockResolvedValueOnce([{ inboxId: INBOX_ID, installations: installations(10) }])
      .mockResolvedValue([{ inboxId: INBOX_ID, installations: installations(9) }])
    revokeInstallations.mockRejectedValueOnce(new Error("timeout"))
    const storage = memoryInbox()
    await createThroughBackoff(storage)
    expect(revokeInstallations).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledTimes(1)
    expect(await stamped(storage)).toBe(false)
  })

  it("does not revoke when the cooldown cannot be reserved", async () => {
    create.mockResolvedValue(fakeClient())
    inboxWith(installations(10))
    const storage = memoryInbox()
    storage.setRevokedAtMs = async () => {
      throw new Error("quota")
    }
    await createThroughBackoff(storage)
    expect(revokeInstallations).not.toHaveBeenCalled()
    expect(create).toHaveBeenCalledTimes(1)
  })
})

describe("WebXmtpClient abandoned cold start", () => {
  it("throws before any SDK call when already abandoned", async () => {
    const ac = new AbortController()
    ac.abort()
    await expect(createWith(await builtInbox("inbox-cached"), MSK, ac.signal)).rejects.toThrow(
      "abandoned",
    )
    expect(build).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expectNoCapCheck()
  })

  it("never builds when abandoned during a failing warm start", async () => {
    const ac = new AbortController()
    build.mockImplementation(async () => {
      ac.abort()
      throw new Error("stale db")
    })
    await expect(createWith(await builtInbox("inbox-cached"), MSK, ac.signal)).rejects.toThrow(
      "abandoned",
    )
    expect(create).not.toHaveBeenCalled()
    expectNoCapCheck()
  })

  it("closes a warm-built client when abandoned during the build", async () => {
    const ac = new AbortController()
    const built = fakeClient({ inboxId: "inbox-cached" })
    build.mockImplementation(async () => {
      ac.abort()
      return built
    })
    await expect(createWith(await builtInbox("inbox-cached"), MSK, ac.signal)).rejects.toThrow(
      "abandoned",
    )
    expect(built.isRegistered).not.toHaveBeenCalled()
    expect(built.close).toHaveBeenCalledTimes(1)
    expect(create).not.toHaveBeenCalled()
  })

  it("does not look up the inbox when abandoned during backend creation", async () => {
    const ac = new AbortController()
    createBackend.mockImplementation(async () => {
      ac.abort()
      return BACKEND
    })
    await expect(createWith(memoryInbox(), MSK, ac.signal)).rejects.toThrow("abandoned")
    expect(getInboxIdForIdentifier).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it("does not fetch state when abandoned during the inbox lookup", async () => {
    const ac = new AbortController()
    getInboxIdForIdentifier.mockImplementation(async () => {
      ac.abort()
      return INBOX_ID
    })
    await expect(createWith(memoryInbox(), MSK, ac.signal)).rejects.toThrow("abandoned")
    expect(fetchInboxStates).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it("does not revoke when abandoned during the inbox state fetch", async () => {
    const ac = new AbortController()
    getInboxIdForIdentifier.mockResolvedValue(INBOX_ID)
    fetchInboxStates.mockImplementation(async () => {
      ac.abort()
      return [{ inboxId: INBOX_ID, installations: installations(10) }]
    })
    await expect(createWith(memoryInbox(), MSK, ac.signal)).rejects.toThrow("abandoned")
    expect(revokeInstallations).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it("releases the reservation when abandoned while reserving the cooldown", async () => {
    const ac = new AbortController()
    inboxWith(installations(10))
    const storage = memoryInbox()
    const reserve = storage.setRevokedAtMs
    storage.setRevokedAtMs = async (inboxId, ms) => {
      if (ms !== undefined) ac.abort()
      return reserve(inboxId, ms)
    }
    await expect(createWith(storage, MSK, ac.signal)).rejects.toThrow("abandoned")
    expect(revokeInstallations).not.toHaveBeenCalled()
    expect(await stamped(storage)).toBe(false)
    expect(create).not.toHaveBeenCalled()
  })

  it("does not build when abandoned during the revoke", async () => {
    const ac = new AbortController()
    inboxWith(installations(10))
    revokeInstallations.mockImplementation(async () => {
      ac.abort()
    })
    const storage = memoryInbox()
    await expect(createWith(storage, MSK, ac.signal)).rejects.toThrow("abandoned")
    expect(revokeInstallations).toHaveBeenCalledTimes(1)
    expect(await stamped(storage)).toBe(true)
    expect(create).not.toHaveBeenCalled()
  })

  it("does not register a client built for an abandoned attempt", async () => {
    const ac = new AbortController()
    const built = fakeClient()
    create.mockImplementation(async () => {
      ac.abort()
      return built
    })
    await expect(createWith(memoryInbox(), MSK, ac.signal)).rejects.toThrow("abandoned")
    expect(built.close).toHaveBeenCalledTimes(1)
    expect(built.register).not.toHaveBeenCalled()
  })

  it("closes a client that registered after the attempt was abandoned, but keeps the cache", async () => {
    const ac = new AbortController()
    const built = fakeClient({
      register: async () => {
        ac.abort()
      },
    })
    create.mockResolvedValue(built)
    const storage = memoryInbox()
    await expect(createWith(storage, MSK, ac.signal)).rejects.toThrow("abandoned")
    expect(built.close).toHaveBeenCalledTimes(1)
    expect(await storage.built(BOOTSTRAP_ADDRESS)).toBe(true)
  })

  it("stops retrying the check when abandoned during the backoff", async () => {
    const ac = new AbortController()
    createBackend.mockRejectedValue(new Error("offline"))
    vi.useFakeTimers()
    try {
      const pending = createWith(memoryInbox(), MSK, ac.signal)
      pending.catch(() => {})
      await vi.advanceTimersByTimeAsync(0)
      expect(createBackend).toHaveBeenCalledTimes(1)
      ac.abort()
      await expect(pending).rejects.toThrow("abandoned")
      expect(createBackend).toHaveBeenCalledTimes(1)
      expect(create).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
