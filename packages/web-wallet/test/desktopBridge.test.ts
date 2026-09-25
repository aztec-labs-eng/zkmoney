/**
 * The desktop bridge client's send check: a launcher without `recheck` is refused before anything is
 * created, each helper check runs the caller's recheck once within its budget, and every exit after
 * an approval reports that a send may still land.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  DesktopBridgeUpdateRequiredError,
  DesktopRecheckTimeoutError,
  DesktopSendUnresolvedError,
  getDesktopL1Bridge,
  submitViaDesktopBridge,
} from "../src/platform/desktopBridge"

const PATH = "/desktop/l1-submit"
const ID = "ab".repeat(16)
const ANSWER = `${PATH}/${ID}/recheck`
const HASH = `0x${"12".repeat(32)}` as const
const params = {
  tx: { to: `0x${"cd".repeat(20)}` as const, data: "0x" as const, chainId: 1 },
  display: { title: "Fund your zk.money deposit", lines: [] as [string, string][] },
}

type Status = { state: string; check?: number; txHash?: string; message?: string }
let statuses: Status[]
let posts: { url: string; body: Record<string, unknown> }[]
let failAnswers: boolean
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (init?.method === "POST") {
    posts.push({ url, body: JSON.parse(String(init.body)) })
    if (url === ANSWER && failAnswers) throw new TypeError("fetch failed")
    return Response.json(url === PATH ? { id: ID } : { state: "ok" })
  }
  return Response.json(statuses.length > 1 ? statuses.shift() : statuses[0])
})

function launcher(capabilities?: unknown) {
  ;(globalThis as { __ZKMONEY_DESKTOP_BRIDGE__?: unknown }).__ZKMONEY_DESKTOP_BRIDGE__ = {
    l1SubmitPath: PATH,
    ...(capabilities === undefined ? {} : { capabilities }),
  }
}

/** Runs the poll loop to completion on fake timers. */
async function settle<T>(promise: Promise<T>): Promise<T> {
  const outcome = promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  )
  for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(2_000)
  const result = await outcome
  if ("error" in result) throw result.error
  return result.value
}

const answers = () => posts.filter((p) => p.url === ANSWER).map((p) => p.body)

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("fetch", fetchMock)
  fetchMock.mockClear()
  statuses = []
  posts = []
  failAnswers = false
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete (globalThis as { __ZKMONEY_DESKTOP_BRIDGE__?: unknown }).__ZKMONEY_DESKTOP_BRIDGE__
})

describe("getDesktopL1Bridge", () => {
  it("reads the launcher's capabilities and treats a missing list as none", () => {
    launcher(["recheck", 7])
    expect(getDesktopL1Bridge()).toEqual({ l1SubmitPath: PATH, capabilities: ["recheck"] })
    launcher()
    expect(getDesktopL1Bridge()).toEqual({ l1SubmitPath: PATH, capabilities: [] })
  })
})

describe("submitViaDesktopBridge without a recheck", () => {
  it("refuses a checked send on a launcher without recheck before creating anything", async () => {
    launcher()
    const recheck = vi.fn(async () => {})
    await expect(submitViaDesktopBridge({ ...params, recheck })).rejects.toBeInstanceOf(
      DesktopBridgeUpdateRequiredError,
    )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(recheck).not.toHaveBeenCalled()
  })

  it.each([[undefined], [["recheck"]]])(
    "sends an unchecked request unchanged (launcher capabilities %j)",
    async (capabilities) => {
      launcher(capabilities)
      statuses = [{ state: "pending" }, { state: "submitted", txHash: HASH }]
      await expect(settle(submitViaDesktopBridge(params))).resolves.toBe(HASH)
      expect(posts).toEqual([{ url: PATH, body: { tx: params.tx, display: params.display } }])
    },
  )

  it("keeps plain errors unwrapped", async () => {
    launcher(["recheck"])
    statuses = [{ state: "superseded" }]
    const error = await settle(submitViaDesktopBridge(params)).catch((e: unknown) => e)
    expect(error).not.toBeInstanceOf(DesktopSendUnresolvedError)
    expect((error as Error).message).toBe("This transaction request was replaced by a newer one")
  })
})

describe("submitViaDesktopBridge with a recheck", () => {
  beforeEach(() => launcher(["recheck"]))

  it("answers each helper check once and returns the hash the helper reports", async () => {
    const recheck = vi.fn(async () => {})
    statuses = [
      { state: "pending", check: 0 },
      { state: "checking", check: 1 },
      { state: "checking", check: 1 },
      { state: "authorized", check: 1 },
      // The wallet prompt was declined and the helper asked again.
      { state: "checking", check: 2 },
      { state: "submitted", check: 2, txHash: HASH },
    ]
    await expect(settle(submitViaDesktopBridge({ ...params, recheck }))).resolves.toBe(HASH)
    expect(recheck).toHaveBeenCalledTimes(2)
    expect(posts[0]).toEqual({
      url: PATH,
      body: { tx: params.tx, display: params.display, recheck: true },
    })
    expect(answers()).toEqual([
      { check: 1, ok: true },
      { check: 2, ok: true },
    ])
  })

  it("never answers a check number it has already passed", async () => {
    const recheck = vi.fn(async () => {})
    statuses = [
      { state: "checking", check: 2 },
      { state: "checking", check: 1 },
      { state: "submitted", check: 2, txHash: HASH },
    ]
    await expect(settle(submitViaDesktopBridge({ ...params, recheck }))).resolves.toBe(HASH)
    expect(answers()).toEqual([{ check: 2, ok: true }])
  })

  it("refuses before any approval with the recheck's own error: nothing was sent", async () => {
    const refusal = new Error("x".repeat(600))
    const recheck = vi.fn(async () => {
      throw refusal
    })
    statuses = [{ state: "checking", check: 1 }]
    await expect(settle(submitViaDesktopBridge({ ...params, recheck }))).rejects.toBe(refusal)
    expect(recheck).toHaveBeenCalledOnce()
    expect(answers()).toEqual([{ check: 1, ok: false, message: "x".repeat(500) }])
    // Create, one status read, one answer: nothing after the refusal.
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it("still rethrows the refusal when posting it fails", async () => {
    failAnswers = true
    const refusal = new Error("Network capacity changed.")
    statuses = [{ state: "checking", check: 1 }]
    await expect(
      settle(submitViaDesktopBridge({ ...params, recheck: () => Promise.reject(refusal) })),
    ).rejects.toBe(refusal)
  })

  it("refuses a recheck that does not settle within its budget and never approves it later", async () => {
    let finish = () => {}
    const recheck = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    statuses = [{ state: "checking", check: 1 }]
    const error = await settle(submitViaDesktopBridge({ ...params, recheck })).catch((e) => e)
    expect(error).toBeInstanceOf(DesktopRecheckTimeoutError)
    finish()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(answers()).toEqual([{ check: 1, ok: false, message: error.message }])
  })

  it("keeps waiting after a refusal that follows an approval, and returns the earlier prompt's hash", async () => {
    const refusal = new Error("Network capacity changed.")
    const recheck = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(refusal)
    statuses = [
      { state: "checking", check: 1 },
      { state: "checking", check: 2 },
      { state: "refused", check: 2, message: refusal.message },
      { state: "submitted", check: 2, txHash: HASH },
    ]
    await expect(settle(submitViaDesktopBridge({ ...params, recheck }))).resolves.toBe(HASH)
    expect(answers()).toEqual([
      { check: 1, ok: true },
      { check: 2, ok: false, message: refusal.message },
    ])
  })

  it("reports a refusal after an approval as unresolved when no hash arrives", async () => {
    const refusal = new Error("Network capacity changed.")
    const recheck = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(refusal)
    statuses = [
      { state: "checking", check: 1 },
      { state: "checking", check: 2 },
      { state: "refused", check: 2, message: refusal.message },
    ]
    const error = await settle(
      submitViaDesktopBridge({ ...params, recheck, timeoutMs: 20_000 }),
    ).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(DesktopSendUnresolvedError)
    expect((error as Error).cause).toBe(refusal)
  })

  it.each([
    ["the deadline passes", [{ state: "authorized", check: 1 }]],
    ["the request is superseded", [{ state: "superseded", check: 1 }]],
    ["the helper reports an error", [{ state: "error", check: 1, message: "boom" }]],
  ])("reports an approved send as unresolved when %s", async (_case, after) => {
    // A failed approval post still counts: the launcher may have recorded it.
    failAnswers = true
    statuses = [{ state: "checking", check: 1 }, ...after]
    const error = await settle(
      submitViaDesktopBridge({ ...params, recheck: async () => {}, timeoutMs: 20_000 }),
    ).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(DesktopSendUnresolvedError)
  })

  it("times out without wrapping when no check was ever approved", async () => {
    statuses = [{ state: "pending", check: 0 }]
    const error = await settle(
      submitViaDesktopBridge({ ...params, recheck: async () => {}, timeoutMs: 20_000 }),
    ).catch((e: unknown) => e)
    expect(error).not.toBeInstanceOf(DesktopSendUnresolvedError)
    expect((error as Error).message).toMatch(/^Timed out waiting/)
  })
})
