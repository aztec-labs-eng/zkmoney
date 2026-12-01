// @vitest-environment node
/**
 * The account's XMTP client as a Service: built while the account is ready and `when` holds,
 * closed when either stops, bounded while it builds, and built again on its backoff after a
 * failure. An unsupported browser never builds it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  openXmtpClient,
  XMTP_CREATE_CLIENT_TIMEOUT_MS,
  type XmtpClientDeps,
  type XmtpClientHandle,
} from "../../../src/engine/messaging/xmtpClient"
import { fixed, valueOf } from "../../../src/engine/runtime/service"
import { memoryStore } from "../../../src/engine/store/store"

const DB_KEY = new Uint8Array(32).fill(7)

const flush = () => vi.advanceTimersByTimeAsync(0)

type Deps = XmtpClientDeps<XmtpClientHandle>

/** A createClient fake that records the signal each build was handed and settles on demand. */
function deferredClient() {
  const signals: AbortSignal[] = []
  const settles: { resolve(c: XmtpClientHandle): void; reject(e: unknown): void }[] = []
  const createClient = vi.fn<Deps["createClient"]>(
    (_key, signal) =>
      new Promise((resolve, reject) => {
        signals.push(signal)
        settles.push({ resolve, reject })
      }),
  )
  return { createClient, signals, settles }
}

function open(deps: Partial<Deps> = {}) {
  const close = vi.fn()
  const createClient = vi.fn<Deps["createClient"]>(async () => ({ close }))
  const client = openXmtpClient({
    account: fixed("account", {}),
    when: memoryStore(true).readonly,
    supported: true,
    deriveDbKey: async () => DB_KEY,
    createClient,
    ...deps,
  })
  return { client, close, createClient }
}

describe("openXmtpClient", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, "warn").mockImplementation(() => {})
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
    expect(client.get().status).toBe("pending")

    on.set(true)
    await flush()
    expect(createClient).toHaveBeenCalledWith(DB_KEY, expect.any(AbortSignal))
    expect(client.get().status).toBe("ready")

    on.set(false)
    await flush()
    expect(close).toHaveBeenCalledTimes(1)
    expect(client.get().status).toBe("pending")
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
      .fn<Deps["createClient"]>()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValue({ close })
    const { client } = open({ createClient })
    await flush()
    expect(client.get().status).toBe("failed")
    await expect(client.ready()).rejects.toMatchObject({ code: "messaging.failed" })

    await vi.advanceTimersByTimeAsync(4_999)
    expect(createClient).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(createClient).toHaveBeenCalledTimes(2)
    expect(client.get().status).toBe("ready")
  })

  it("fails a build that hangs past the bound, aborts it, and closes the client it settles with", async () => {
    const deferred = deferredClient()
    const { client } = open({ createClient: deferred.createClient })
    await flush()
    expect(deferred.signals[0]!.aborted).toBe(false)

    await vi.advanceTimersByTimeAsync(XMTP_CREATE_CLIENT_TIMEOUT_MS)
    expect(client.get().status).toBe("failed")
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
    expect(client.get().status).toBe("failed")
  })

  it("never builds in a browser that cannot run the client, and never tries again", async () => {
    const { client, createClient } = open({ supported: false })
    await flush()
    await expect(client.ready()).rejects.toMatchObject({ code: "messaging.unsupported" })

    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(createClient).not.toHaveBeenCalled()
    expect(client.get().status).toBe("failed")
    const unsupported = vi
      .mocked(console.warn)
      .mock.calls.filter(
        ([line, error]) =>
          String(line).includes("[service] xmtpClient failed") &&
          (error as { code?: string }).code === "messaging.unsupported",
      )
    expect(unsupported).toHaveLength(1)
  })
})
