import { describe, expect, it, vi } from "vitest"

import {
  XMTP_INBOX_ID_STORAGE_KEY,
  XMTP_RECEIVE_CONSENT_STATES,
  isXmtpReachable,
  normalizeCanMessage,
  sendConnectBackCore,
  startXmtpClient,
} from "../../src/xmtp/clientCore"

function memoryStore(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed))
  return {
    map,
    getItem: vi.fn(async (k: string) => map.get(k) ?? null),
    setItem: vi.fn(async (k: string, v: string) => {
      map.set(k, v)
    }),
  }
}

describe("startXmtpClient", () => {
  it("cold-starts when no inboxId is cached and persists the fresh id", async () => {
    const store = memoryStore()
    const cold = vi.fn(async () => ({ inboxId: "inbox-1" }))
    const warm = vi.fn()
    const result = await startXmtpClient(store, { cold, warm: warm as never })

    expect(cold).toHaveBeenCalledTimes(1)
    expect(warm).not.toHaveBeenCalled()
    expect(result.isFirstInstallation).toBe(true)
    expect(store.map.get(XMTP_INBOX_ID_STORAGE_KEY)).toBe("inbox-1")
  })

  it("warm-starts with the cached inboxId and re-persists the client's id", async () => {
    const store = memoryStore({ [XMTP_INBOX_ID_STORAGE_KEY]: "inbox-cached" })
    const warm = vi.fn(async (id: string) => ({ inboxId: id }))
    const result = await startXmtpClient(store, { cold: vi.fn() as never, warm })

    expect(warm).toHaveBeenCalledWith("inbox-cached")
    expect(result.isFirstInstallation).toBe(false)
    expect(store.map.get(XMTP_INBOX_ID_STORAGE_KEY)).toBe("inbox-cached")
  })

  it("skips persistence when the client exposes no inboxId", async () => {
    const store = memoryStore()
    await startXmtpClient(store, { cold: async () => ({}), warm: vi.fn() as never })
    expect(store.setItem).not.toHaveBeenCalled()
  })

  it("propagates start errors without touching storage", async () => {
    const store = memoryStore()
    await expect(
      startXmtpClient(store, {
        cold: async () => {
          throw new Error("network down")
        },
        warm: vi.fn() as never,
      }),
    ).rejects.toThrow("network down")
    expect(store.setItem).not.toHaveBeenCalled()
  })
})

describe("normalizeCanMessage", () => {
  it("converts a browser-sdk Map to a Record", () => {
    expect(normalizeCanMessage(new Map([["0xabc", true]]))).toEqual({ "0xabc": true })
  })

  it("passes an RN-sdk Record through untouched", () => {
    const record = { "0xabc": true, "0xdef": false }
    expect(normalizeCanMessage(record)).toBe(record)
  })
})

describe("isXmtpReachable", () => {
  it("resolves via the lowercased key", () => {
    expect(isXmtpReachable({ "0xabc": true }, "0xABC")).toBe(true)
  })

  it("resolves via the exact key", () => {
    expect(isXmtpReachable({ "0xABC": true }, "0xABC")).toBe(true)
  })

  it("is false when neither key is true", () => {
    expect(isXmtpReachable({ "0xabc": false }, "0xABC")).toBe(false)
    expect(isXmtpReachable({}, "0xABC")).toBe(false)
  })
})

describe("sendConnectBackCore", () => {
  it("short-circuits an unreachable peer without sending", async () => {
    const send = vi.fn()
    const result = await sendConnectBackCore(
      { canMessage: async () => ({}), send },
      "0xPeer",
      { version: 1, uuid: "u-1" },
    )
    expect(result).toEqual({ ok: false, reason: "recipient-not-reachable" })
    expect(send).not.toHaveBeenCalled()
  })

  it("sends the built connect-back payload and returns the message id", async () => {
    const send = vi.fn(async () => "msg-1")
    const result = await sendConnectBackCore(
      { canMessage: async () => ({ "0xpeer": true }), send },
      "0xPEER",
      { version: 1, uuid: "u-2" },
    )
    expect(result).toEqual({ ok: true, messageId: "msg-1" })
    expect(send).toHaveBeenCalledWith("0xPEER", { version: 1, uuid: "u-2" })
  })

  it("lets mid-send errors throw", async () => {
    await expect(
      sendConnectBackCore(
        {
          canMessage: async () => ({ "0xpeer": true }),
          send: async () => {
            throw new Error("stream reset")
          },
        },
        "0xpeer",
        { version: 1, uuid: "u-3" },
      ),
    ).rejects.toThrow("stream reset")
  })
})

describe("XMTP_RECEIVE_CONSENT_STATES", () => {
  it("is the allowed+unknown set, denied excluded", () => {
    expect([...XMTP_RECEIVE_CONSENT_STATES]).toEqual(["allowed", "unknown"])
  })
})
