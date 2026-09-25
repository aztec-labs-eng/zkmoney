// @vitest-environment jsdom
/**
 * The campaign side of a wallet sign-in: the intent this tab mints, the proof a return carries, and
 * the exchange that opens the session — refused before any request when the return is not the
 * sign-in this tab asked for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { hasCurrentCampaignSession } from "../src/registration/campaignSession"
import {
  beginWalletSignIn,
  completeWalletSignIn,
  stripWalletSignInReturn,
  walletEnterUrl,
  walletSignInReturn,
  type WalletSessionProof,
} from "../src/registration/walletSignIn"

const encode = (proof: unknown) =>
  btoa(JSON.stringify(proof)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")

const proofFor = (state: string): WalletSessionProof => ({
  address: "0xE0A0000000000000000000000000000000000001",
  state,
  timestamp: 1_700_000_000,
  signature: `0x${"ab".repeat(65)}`,
})

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, "", "/")
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("the intent", () => {
  it("is 32 random bytes kept in this tab, named on the wallet URL", () => {
    const state = beginWalletSignIn()
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(walletEnterUrl("https://wallet.zk.money", state)).toBe(
      `https://wallet.zk.money/enter?campaign=${state}`,
    )
    expect(JSON.parse(sessionStorage.getItem("lcw.wallet-signin")!).state).toBe(state)
  })
})

describe("the return", () => {
  it("is read from the fragment only, and stripped without touching the rest of the URL", () => {
    const state = beginWalletSignIn()
    const proof = proofFor(state)
    expect(walletSignInReturn(`#signin=${encode(proof)}`)).toEqual(proof)
    expect(walletSignInReturn(`?signin=${encode(proof)}`)).toBeNull()
    expect(walletSignInReturn("")).toBeNull()
    expect(walletSignInReturn("#signin=not-json")).toBeNull()
    expect(walletSignInReturn(`#signin=${encode({ ...proof, state: "short" })}`)).toBeNull()

    window.history.replaceState(null, "", `/?invite=abc#signin=${encode(proof)}&other=1`)
    stripWalletSignInReturn()
    expect(window.location.search).toBe("?invite=abc")
    expect(window.location.hash).toBe("#other=1")
  })
})

describe("completing the sign-in", () => {
  it("refuses a return this tab did not ask for, before any request", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    // No intent at all: a crafted link.
    expect(await completeWalletSignIn(proofFor("YW5vdGhlci1pbnRlbnQtc3RhdGU"))).toBe("refused")
    // Another intent: a proof signed for a different sign-in, whoever holds the key.
    beginWalletSignIn()
    expect(await completeWalletSignIn(proofFor("YW5vdGhlci1pbnRlbnQtc3RhdGU"))).toBe("refused")
    expect(fetchMock).not.toHaveBeenCalled()
    expect(hasCurrentCampaignSession()).toBe(false)
  })

  it("refuses an intent older than the window", async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    const state = beginWalletSignIn()
    vi.advanceTimersByTime(16 * 60 * 1000)
    expect(await completeWalletSignIn(proofFor(state))).toBe("refused")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("posts the proof for this tab's intent and remembers the session it opened", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ success: true }), { status: 200 }),
    )
    vi.stubGlobal("fetch", fetchMock)
    const state = beginWalletSignIn()
    const proof = proofFor(state)
    expect(await completeWalletSignIn(proof)).toBe("signed-in")
    expect(fetchMock).toHaveBeenCalledWith(
      "/launch/api/auth/wallet-session",
      expect.objectContaining({ method: "POST", body: JSON.stringify(proof) }),
    )
    expect(hasCurrentCampaignSession()).toBe(true)
    // The intent answered once; the same proof is not this tab's sign-in any more.
    expect(await completeWalletSignIn(proof)).toBe("refused")
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("names a key the campaign never saw, and a proof the server no longer takes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 404 })),
    )
    expect(await completeWalletSignIn(proofFor(beginWalletSignIn()))).toBe("unknown-account")
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 401 })),
    )
    expect(await completeWalletSignIn(proofFor(beginWalletSignIn()))).toBe("refused")
    expect(hasCurrentCampaignSession()).toBe(false)
  })

  it("keeps the intent when the request did not answer, so the same proof posts again", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(new Response("down", { status: 503 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)
    const proof = proofFor(beginWalletSignIn())
    expect(await completeWalletSignIn(proof)).toBe("failed")
    expect(await completeWalletSignIn(proof)).toBe("failed")
    expect(await completeWalletSignIn(proof)).toBe("signed-in")
  })

  it("a request that never answers fails at the deadline", async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_, reject) =>
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            ),
          ),
      ),
    )
    const outcome = completeWalletSignIn(proofFor(beginWalletSignIn()), { timeoutMs: 2_000 })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await outcome).toBe("failed")
  })
})
