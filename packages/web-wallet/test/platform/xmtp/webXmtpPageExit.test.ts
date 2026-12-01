// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createXmtpInbox, memoryBackend, openDatabase } from "@obsidion/front-core"
import { Fr } from "@aztec-labs/aztec.js/fields"

const { create } = vi.hoisted(() => ({ create: vi.fn() }))

vi.mock("@xmtp/browser-sdk", () => ({
  Client: { create },
  createBackend: vi.fn(async () => ({})),
  getInboxIdForIdentifier: vi.fn(async () => undefined),
  ConsentState: { Allowed: 0, Denied: 1, Unknown: 2 },
  IdentifierKind: { Ethereum: 0 },
  LogLevel: { Off: "off" },
  SortDirection: { Ascending: 0 },
  Opfs: { create: vi.fn() },
}))

import { leavePage } from "../../../src/platform/storage/walletStorage"
import { WebXmtpClient } from "../../../src/platform/xmtp/WebXmtpClient"

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/** A cold start whose `Client.create` resolves once `built` is called. */
function coldStart(signal?: AbortSignal) {
  const native = { inboxId: "inbox", register: vi.fn(async () => {}), close: vi.fn() }
  let built!: () => void
  create.mockReturnValue(new Promise((resolve) => (built = () => resolve(native))))
  const building = WebXmtpClient.create({
    msk: new Fr(1n),
    dbEncryptionKey: new Uint8Array(32),
    env: "local",
    inbox: createXmtpInbox({ db: openDatabase(memoryBackend(new Map())) }),
    signal,
  })
  return { native, building, built: () => built() }
}

let assign: ReturnType<typeof vi.fn>

beforeEach(() => {
  assign = vi.fn()
  vi.stubGlobal("location", { assign })
})

afterEach(() => vi.unstubAllGlobals())

describe("WebXmtpClient page exit", () => {
  it("holds a page exit until the client has closed", async () => {
    const start = coldStart()
    start.built()
    const client = await start.building
    const leaving = leavePage("/claim")
    await flush()
    expect(assign).not.toHaveBeenCalled()
    client.close()
    await leaving
    expect(start.native.close).toHaveBeenCalled()
    expect(assign).toHaveBeenCalledWith("/claim")
  })

  it("holds a page exit while it builds, until the abandoned build has closed", async () => {
    const abandon = new AbortController()
    const start = coldStart(abandon.signal)
    start.building.catch(() => {})
    await flush()
    const leaving = leavePage("/claim")
    await flush()
    expect(assign).not.toHaveBeenCalled()
    abandon.abort()
    start.built()
    await flush()
    await leaving
    expect(start.native.close).toHaveBeenCalled()
    expect(assign).toHaveBeenCalledWith("/claim")
    await expect(start.building).rejects.toThrow()
  })
})
