// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  openXmtpClient,
  XMTP_CREATE_CLIENT_TIMEOUT_MS,
  xmtpState,
  type XmtpClientDeps,
  type XmtpClientHandle,
} from "../../../src/engine/messaging/xmtpClient"
import { valueOf } from "../../../src/engine/runtime/service"
import { memoryStore } from "../../../src/engine/store/store"

const DB_KEY = new Uint8Array(32).fill(7)

const flush = () => vi.advanceTimersByTimeAsync(0)

/** A createClient fake that records the signal each build was handed and settles on demand. */
function deferredClient() {
  const signals: AbortSignal[] = []
  const settles: { resolve(c: XmtpClientHandle): void; reject(e: unknown): void }[] = []
  const createClient = vi.fn<XmtpClientDeps<XmtpClientHandle>["createClient"]>(
    (_key, signal) =>
      new Promise((resolve, reject) => {
        signals.push(signal)
        settles.push({ resolve, reject })
      }),
  )
  return { createClient, signals, settles }
}

function open(deps: Partial<XmtpClientDeps<XmtpClientHandle>> = {}) {
  const close = vi.fn()
  const createClient = vi.fn<XmtpClientDeps<XmtpClientHandle>["createClient"]>(async () => ({
    close,
  }))
  const client = openXmtpClient({ deriveDbKey: async () => DB_KEY, createClient, ...deps })
  return { client, close, createClient }
}

describe("openXmtpClient", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.spyOn(console, "error").mockImplementation(() => {})
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("builds only while `when` holds, and closes the client when it stops holding", async () => {
    const on = memoryStore(false)
    const { client, close, createClient } = open({ when: on.readonly })
    await flush()
    expect(createClient).not.toHaveBeenCalled()
    expect(xmtpState(client.get(), on.get())).toBe("off")

    on.set(true)
    await flush()
    expect(createClient).toHaveBeenCalledWith(DB_KEY, expect.any(AbortSignal))
    expect(xmtpState(client.get(), on.get())).toBe("ready")

    on.set(false)
    await flush()
    expect(close).toHaveBeenCalledTimes(1)
    expect(xmtpState(client.get(), on.get())).toBe("off")
  })

  it("closes the client when the service closes, as a lock or a sign-out does", async () => {
    const { client, close } = open()
    await flush()
    expect(valueOf(client)).toBeDefined()

    client.close()
    await flush()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it("builds again on the backoff after a failed build", async () => {
    const close = vi.fn()
    const createClient = vi
      .fn<XmtpClientDeps<XmtpClientHandle>["createClient"]>()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValue({ close })
    const { client } = open({ createClient })
    await flush()
    expect(xmtpState(client.get(), true)).toBe("error")

    await vi.advanceTimersByTimeAsync(4_999)
    expect(createClient).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(createClient).toHaveBeenCalledTimes(2)
    expect(xmtpState(client.get(), true)).toBe("ready")
  })

  it("fails a build that hangs past the bound, aborts it, and closes the client it settles with", async () => {
    const deferred = deferredClient()
    const { client } = open({ createClient: deferred.createClient })
    await flush()
    expect(deferred.signals[0]!.aborted).toBe(false)

    await vi.advanceTimersByTimeAsync(XMTP_CREATE_CLIENT_TIMEOUT_MS)
    expect(xmtpState(client.get(), true)).toBe("error")
    expect(deferred.signals[0]!.aborted).toBe(true)

    const late = { close: vi.fn() }
    deferred.settles[0]!.resolve(late)
    await flush()
    expect(late.close).toHaveBeenCalledTimes(1)
    expect(valueOf(client)).toBeUndefined()
  })

  it("aborts a build in flight when the service closes", async () => {
    const deferred = deferredClient()
    const { client } = open({ createClient: deferred.createClient })
    await flush()

    client.close()
    expect(deferred.signals[0]!.aborted).toBe(true)
  })

  it("never builds once the service closes during key derivation", async () => {
    let releaseKey!: () => void
    const { client, createClient } = open({
      deriveDbKey: () => new Promise((resolve) => (releaseKey = () => resolve(DB_KEY))),
    })
    await flush()
    client.close()
    releaseKey()
    await flush()
    expect(createClient).not.toHaveBeenCalled()
  })

  it("never builds without a 32-byte database key", async () => {
    const { client, createClient } = open({ deriveDbKey: async () => new Uint8Array(16) })
    await flush()
    expect(createClient).not.toHaveBeenCalled()
    expect(xmtpState(client.get(), true)).toBe("error")
  })
})
