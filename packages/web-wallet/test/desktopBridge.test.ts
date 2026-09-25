/**
 * The desktop bridge client's send check: a launcher without `recheck` is refused before anything is
 * created, each helper check runs the caller's recheck once, and a refusal ends the submission.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  DesktopBridgeUpdateRequiredError,
  getDesktopL1Bridge,
  submitViaDesktopBridge,
} from "../src/platform/desktopBridge"

const PATH = "/desktop/l1-submit"
const ID = "ab".repeat(16)
const HASH = `0x${"12".repeat(32)}` as const
const params = {
  tx: { to: `0x${"cd".repeat(20)}` as const, data: "0x" as const, chainId: 1 },
  display: { title: "Fund your zk.money deposit", lines: [] as [string, string][] },
}

type Status = { state: string; check?: number; txHash?: string; message?: string }
let statuses: Status[]
let posts: { url: string; body: Record<string, unknown> }[]
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (init?.method === "POST") {
    posts.push({ url, body: JSON.parse(String(init.body)) })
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
  for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(2_000)
  const result = await outcome
  if ("error" in result) throw result.error
  return result.value
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("fetch", fetchMock)
  fetchMock.mockClear()
  statuses = []
  posts = []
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

describe("submitViaDesktopBridge", () => {
  it("refuses a checked send on a launcher without recheck before creating anything", async () => {
    launcher()
    const recheck = vi.fn(async () => {})
    await expect(submitViaDesktopBridge({ ...params, recheck })).rejects.toBeInstanceOf(
      DesktopBridgeUpdateRequiredError,
    )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(recheck).not.toHaveBeenCalled()
  })

  it("leaves an unchecked send unchanged on an older launcher", async () => {
    launcher()
    statuses = [{ state: "pending" }, { state: "submitted", txHash: HASH }]
    await expect(settle(submitViaDesktopBridge(params))).resolves.toBe(HASH)
    expect(posts).toEqual([{ url: PATH, body: { tx: params.tx, display: params.display } }])
  })

  it("answers each helper check once and returns the hash the helper reports", async () => {
    launcher(["recheck"])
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
    expect(posts).toEqual([
      { url: PATH, body: { tx: params.tx, display: params.display, recheck: true } },
      { url: `${PATH}/${ID}/recheck`, body: { check: 1, ok: true } },
      { url: `${PATH}/${ID}/recheck`, body: { check: 2, ok: true } },
    ])
  })

  it("posts a refusal, then rethrows the recheck's own error without polling further", async () => {
    launcher(["recheck"])
    const refusal = new Error("x".repeat(600))
    const recheck = vi.fn(async () => {
      throw refusal
    })
    statuses = [{ state: "checking", check: 1 }]
    await expect(settle(submitViaDesktopBridge({ ...params, recheck }))).rejects.toBe(refusal)
    expect(recheck).toHaveBeenCalledOnce()
    expect(posts[1]).toEqual({
      url: `${PATH}/${ID}/recheck`,
      body: { check: 1, ok: false, message: "x".repeat(500) },
    })
    // Create, one status read, one answer: nothing after the refusal.
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})
