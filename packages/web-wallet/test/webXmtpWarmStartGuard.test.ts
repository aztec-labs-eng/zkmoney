// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { IStorageAdapter } from "@obsidion/front-core"
import { Fr } from "@aztec/aztec.js/fields"

const { build, create } = vi.hoisted(() => ({ build: vi.fn(), create: vi.fn() }))

vi.mock("@xmtp/browser-sdk", () => ({
  Client: { build, create },
  ConsentState: { Allowed: 0, Denied: 1, Unknown: 2 },
  IdentifierKind: { Ethereum: 0 },
  LogLevel: { Off: "off" },
  SortDirection: { Ascending: 0 },
  Opfs: { create: vi.fn() },
}))

import {
  WebXmtpClient,
  XMTP_INBOX_ID_STORAGE_KEY,
  createWebXmtpSigner,
  xmtpInboxIdStorageKey,
} from "../src/platform/xmtp/WebXmtpClient"

// Same fixture MSK the identity-parity test pins.
const MSK = new Fr(0x1d2e6d495f21b28eb37e21e0dbbbd45dc18ed2eb2785be076d1c1d18c9c0efbbn)
const MSK_B = new Fr(2n)
const CACHE_KEY = xmtpInboxIdStorageKey(createWebXmtpSigner(MSK).material.address)

function memoryStorage(seed: Record<string, string> = {}): IStorageAdapter & { map: Map<string, string> } {
  const map = new Map(Object.entries(seed))
  return {
    map,
    getItem: async (key) => map.get(key) ?? null,
    setItem: async (key, value) => void map.set(key, value),
    removeItem: async (key) => void map.delete(key),
    clear: async () => void map.clear(),
  } as IStorageAdapter & { map: Map<string, string> }
}

function fakeClient(overrides: { inboxId?: string; registered?: boolean } = {}) {
  return {
    inboxId: overrides.inboxId ?? "inbox-fresh",
    isRegistered: vi.fn(async () => overrides.registered ?? true),
    close: vi.fn(),
  }
}

async function createWith(storage: IStorageAdapter, msk: { toBigInt(): bigint } = MSK) {
  return WebXmtpClient.create({ msk, dbEncryptionKey: new Uint8Array(32), env: "local", storage })
}

describe("WebXmtpClient warm-start registration guard", () => {
  beforeEach(() => {
    build.mockReset()
    create.mockReset()
  })

  it("cold-starts via Client.create when no inboxId is cached for this account", async () => {
    const storage = memoryStorage()
    create.mockResolvedValue(fakeClient())
    const client = await createWith(storage)
    expect(create).toHaveBeenCalledTimes(1)
    expect(build).not.toHaveBeenCalled()
    expect(client.isFirstInstallation).toBe(true)
    expect(storage.map.get(CACHE_KEY)).toBe("inbox-fresh")
    expect(storage.map.has(XMTP_INBOX_ID_STORAGE_KEY)).toBe(false)
  })

  it("warm-starts via Client.build when this account's cached client is registered", async () => {
    const storage = memoryStorage({ [CACHE_KEY]: "inbox-cached" })
    build.mockResolvedValue(fakeClient({ inboxId: "inbox-cached" }))
    const client = await createWith(storage)
    expect(build).toHaveBeenCalledTimes(1)
    expect(create).not.toHaveBeenCalled()
    expect(client.isFirstInstallation).toBe(false)
  })

  it("ignores a leftover unkeyed inboxId from a previous account", async () => {
    const storage = memoryStorage({ [XMTP_INBOX_ID_STORAGE_KEY]: "inbox-stale-global" })
    create.mockResolvedValue(fakeClient())
    await createWith(storage)
    expect(build).not.toHaveBeenCalled()
    expect(create).toHaveBeenCalledTimes(1)
    expect(storage.map.has(XMTP_INBOX_ID_STORAGE_KEY)).toBe(false)
    expect(storage.map.get(CACHE_KEY)).toBe("inbox-fresh")
  })

  it("does not warm-start from another account's cached inboxId", async () => {
    const storage = memoryStorage({ [CACHE_KEY]: "inbox-a" })
    create.mockResolvedValue(fakeClient({ inboxId: "inbox-b" }))
    const client = await createWith(storage, MSK_B)
    expect(build).not.toHaveBeenCalled()
    expect(create).toHaveBeenCalledTimes(1)
    expect(client.isFirstInstallation).toBe(true)
    expect(storage.map.get(CACHE_KEY)).toBe("inbox-a")
    expect(storage.map.get(xmtpInboxIdStorageKey(createWebXmtpSigner(MSK_B).material.address))).toBe(
      "inbox-b",
    )
  })

  it("falls back to Client.create when the warm-started client is unregistered", async () => {
    const storage = memoryStorage({ [CACHE_KEY]: "inbox-stale" })
    const unregistered = fakeClient({ inboxId: "inbox-stale", registered: false })
    build.mockResolvedValue(unregistered)
    create.mockResolvedValue(fakeClient({ inboxId: "inbox-new" }))
    const client = await createWith(storage)
    expect(unregistered.close).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledTimes(1)
    expect(client.isFirstInstallation).toBe(true)
    expect(storage.map.get(CACHE_KEY)).toBe("inbox-new")
  })

  it("falls back to Client.create when Client.build throws", async () => {
    const storage = memoryStorage({ [CACHE_KEY]: "inbox-stale" })
    build.mockRejectedValue(new Error("no local db"))
    create.mockResolvedValue(fakeClient({ inboxId: "inbox-new" }))
    const client = await createWith(storage)
    expect(create).toHaveBeenCalledTimes(1)
    expect(client.isFirstInstallation).toBe(true)
    expect(storage.map.get(CACHE_KEY)).toBe("inbox-new")
  })
})
