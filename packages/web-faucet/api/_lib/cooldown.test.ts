import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CooldownError, reserveCooldown, resetCooldowns } from "./cooldown.js"

describe("cooldown (in-memory fallback)", () => {
  beforeEach(resetCooldowns)

  it("reserves the slot at check time, so a concurrent duplicate is blocked", async () => {
    const t0 = 1_000_000
    await expect(reserveCooldown(["k"], 60, t0)).resolves.toBeUndefined()
    await expect(reserveCooldown(["k"], 60, t0 + 1)).rejects.toThrow(CooldownError)
  })

  it("reports remaining seconds and frees up after the window", async () => {
    const t0 = 1_000_000
    await reserveCooldown(["k"], 60, t0)
    await expect(reserveCooldown(["k"], 60, t0 + 10_000)).rejects.toMatchObject({
      retryAfterSeconds: 50,
    })
    await expect(reserveCooldown(["k"], 60, t0 + 61_000)).resolves.toBeUndefined()
  })

  it("blocks if any key is hot and stamps none in that case", async () => {
    const t0 = 1_000_000
    await reserveCooldown(["a"], 60, t0)
    await expect(reserveCooldown(["b", "a"], 60, t0 + 1_000)).rejects.toThrow(CooldownError)
    await expect(reserveCooldown(["b"], 60, t0 + 2_000)).resolves.toBeUndefined()
  })

  it("is a no-op with a zero window", async () => {
    await reserveCooldown(["k"], 0, 1_000_000)
    await expect(reserveCooldown(["k"], 0, 1_000_001)).resolves.toBeUndefined()
  })
})

describe("cooldown (Upstash Redis)", () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io"
    process.env.UPSTASH_REDIS_REST_TOKEN = "token-123"
    vi.stubGlobal("fetch", fetchMock)
    fetchMock.mockReset()
  })
  afterEach(() => {
    delete process.env.UPSTASH_REDIS_REST_URL
    delete process.env.UPSTASH_REDIS_REST_TOKEN
    vi.unstubAllGlobals()
  })

  function redisReply(body: unknown, ok = true, status = 200) {
    return { ok, status, json: async () => body }
  }

  it("sends an atomic EVAL with all keys and the window in ms", async () => {
    fetchMock.mockResolvedValue(redisReply({ result: 0 }))
    await reserveCooldown(["mainnet:actor:sub-1", "mainnet:to:0xabc"], 600)
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://example.upstash.io")
    expect(init.headers.Authorization).toBe("Bearer token-123")
    const command = JSON.parse(init.body)
    expect(command[0]).toBe("EVAL")
    expect(command[2]).toBe("2")
    expect(command).toContain("mainnet:actor:sub-1")
    expect(command).toContain("mainnet:to:0xabc")
    expect(command.at(-1)).toBe("600000")
  })

  it("maps a positive PTTL reply to a CooldownError with seconds", async () => {
    fetchMock.mockResolvedValue(redisReply({ result: 45_500 }))
    await expect(reserveCooldown(["k"], 600)).rejects.toMatchObject({ retryAfterSeconds: 46 })
  })

  it("fails closed on store errors", async () => {
    fetchMock.mockResolvedValue(redisReply({}, false, 503))
    await expect(reserveCooldown(["k"], 600)).rejects.toThrow(/cooldown store unavailable/)

    fetchMock.mockResolvedValue(redisReply({ error: "WRONGPASS" }))
    await expect(reserveCooldown(["k"], 600)).rejects.toThrow(/cooldown store error/)

    fetchMock.mockResolvedValue(redisReply({ result: "garbage" }))
    await expect(reserveCooldown(["k"], 600)).rejects.toThrow(/malformed/)
  })

  it("still skips the store entirely for a zero window", async () => {
    await reserveCooldown(["k"], 0)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
