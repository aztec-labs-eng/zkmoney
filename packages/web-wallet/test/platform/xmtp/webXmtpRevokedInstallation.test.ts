// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { deriveBootstrapKey, type IStorageAdapter } from "@obsidion/front-core"
import { Fr } from "@aztec-labs/aztec.js/fields"

const { build, create, files, opfsCreate } = vi.hoisted(() => ({
  build: vi.fn(),
  create: vi.fn(),
  files: new Set<string>(),
  opfsCreate: vi.fn(),
}))

function FakeClient() {
  const client = {
    close: vi.fn(),
    async init() {
      Object.assign(client, await build())
    },
  }
  return client
}

vi.mock("@xmtp/browser-sdk", () => ({
  Client: Object.assign(FakeClient, {
    create,
    fetchInboxStates: vi.fn(async () => []),
    revokeInstallations: vi.fn(),
  }),
  createBackend: vi.fn(async () => ({})),
  getInboxIdForIdentifier: vi.fn(async () => undefined),
  ConsentState: { Allowed: 0, Denied: 1, Unknown: 2 },
  IdentifierKind: { Ethereum: 0 },
  LogLevel: { Off: "off" },
  SortDirection: { Ascending: 0 },
  Opfs: { create: opfsCreate },
}))

import { WebXmtpClient, xmtpInboxIdStorageKey } from "../../../src/platform/xmtp/WebXmtpClient"

const MSK = new Fr(0x1d2e6d495f21b28eb37e21e0dbbbd45dc18ed2eb2785be076d1c1d18c9c0efbbn)
const CACHE_KEY = xmtpInboxIdStorageKey(deriveBootstrapKey(MSK).address)
const INBOX = "inbox-1"

function storage(): IStorageAdapter {
  const map = new Map<string, string>([[CACHE_KEY, INBOX]])
  return {
    getItem: async (key) => map.get(key) ?? null,
    setItem: async (key, value) => void map.set(key, value),
    removeItem: async (key) => void map.delete(key),
    clear: async () => void map.clear(),
  }
}

/** A client whose own installation is `id`, on an inbox the network says holds `listed`. */
function client(id: string, listed: () => string[]) {
  let onFail: (() => void) | undefined
  return {
    inboxId: INBOX,
    installationId: id,
    installationIdBytes: undefined,
    isRegistered: vi.fn(async () => true),
    register: vi.fn(async () => {}),
    close: vi.fn(),
    preferences: {
      fetchInboxState: vi.fn(async () => ({
        installations: listed().map((i) => ({ id: i, bytes: new Uint8Array() })),
      })),
    },
    conversations: {
      streamAllMessages: vi.fn(async (opts: { onFail: () => void }) => {
        onFail = opts.onFail
        return { end: async () => {} }
      }),
    },
    failStream: () => onFail?.(),
  }
}

const createWith = (onRevoked?: () => void) =>
  WebXmtpClient.create({
    msk: MSK,
    dbEncryptionKey: new Uint8Array(32),
    env: "local",
    storage: storage(),
    ...(onRevoked ? { onRevoked } : {}),
  })

beforeEach(() => {
  build.mockReset()
  create.mockReset()
  files.clear()
  opfsCreate.mockReset()
  opfsCreate.mockResolvedValue({
    listFiles: async () => [...files],
    deleteFile: async (f: string) => files.delete(f),
    close: () => {},
  })
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("WebXmtpClient revoked installation", () => {
  it("warm-starts when the network still lists this installation", async () => {
    build.mockResolvedValue(client("aa", () => ["AA", "bb"]))
    const xmtp = await createWith()
    expect(xmtp.isFirstInstallation).toBe(false)
    expect(create).not.toHaveBeenCalled()
  })

  it("deletes the revoked installation's database and cold-starts", async () => {
    files.add(`xmtp-local-${INBOX}.db3`)
    files.add("xmtp-local-other.db3")
    const revoked = client("aa", () => ["bb"])
    build.mockResolvedValue(revoked)
    create.mockResolvedValue(client("cc", () => ["bb", "cc"]))
    const xmtp = await createWith()
    expect(revoked.close).toHaveBeenCalled()
    expect([...files]).toEqual(["xmtp-local-other.db3"])
    expect(create).toHaveBeenCalledTimes(1)
    expect(xmtp.isFirstInstallation).toBe(true)
  })

  it("keeps the installation when the inbox state cannot be read", async () => {
    const offline = client("aa", () => {
      throw new Error("offline")
    })
    build.mockResolvedValue(offline)
    const xmtp = await createWith()
    expect(xmtp.isFirstInstallation).toBe(false)
    expect(create).not.toHaveBeenCalled()
  })

  it("asks for a restart once when a failed stream finds the installation revoked", async () => {
    let listed = ["aa"]
    const live = client("aa", () => listed)
    build.mockResolvedValue(live)
    const onRevoked = vi.fn()
    const xmtp = await createWith(onRevoked)
    await xmtp.subscribeAllMessages(() => {})

    live.failStream()
    await vi.waitFor(() => expect(live.preferences.fetchInboxState).toHaveBeenCalledTimes(2))
    expect(onRevoked).not.toHaveBeenCalled()

    listed = ["bb"]
    live.failStream()
    live.failStream()
    await vi.waitFor(() => expect(onRevoked).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 10))
    expect(onRevoked).toHaveBeenCalledTimes(1)
  })
})
