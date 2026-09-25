// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fetchSessionUser } from "../src/auth"
import { isJoined, setJoined, setVerifiedRoles } from "../src/mocks"
import {
  hasCurrentCampaignSession,
  rememberCampaignSession,
} from "../src/registration/campaignSession"
import { arrivedSignedOut, completeSignOut } from "../src/signedOut"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("arriving signed out", () => {
  it("reads only the wallet's marker", () => {
    expect(arrivedSignedOut("?signedout=1")).toBe(true)
    expect(arrivedSignedOut("?signedout=1&invite=abc")).toBe(true)
    expect(arrivedSignedOut("?signedout=0")).toBe(false)
    expect(arrivedSignedOut("?joined=1")).toBe(false)
    expect(arrivedSignedOut("")).toBe(false)
  })
})

describe("completing the sign-out the wallet asked for", () => {
  const signedIn = () => {
    setJoined(true)
    setVerifiedRoles(["past-zk-user"])
    rememberCampaignSession()
    localStorage.setItem("lcw.passkey-hint", "hint")
    localStorage.setItem("lcw.reservation", "reservation")
  }
  const signOutAnswers = (status: number) =>
    vi.fn(async (url: string) =>
      url.endsWith("/api/auth/sign-out")
        ? new Response("{}", { status })
        : // The cookie the failed request left standing still names the user.
          new Response(JSON.stringify({ user: { id: "u1", handle: "alice", image: null } })),
    )

  beforeEach(() => {
    localStorage.clear()
    window.history.replaceState(null, "", "/")
  })

  it("ends the session, clears what the shell reads, and strips the marker", async () => {
    const fetchMock = signOutAnswers(200)
    vi.stubGlobal("fetch", fetchMock)
    signedIn()
    window.history.replaceState(null, "", "/?signedout=1&invite=abc")

    expect(await completeSignOut()).toBe("done")

    expect(fetchMock).toHaveBeenCalledWith(
      "/launch/api/auth/sign-out",
      expect.objectContaining({ method: "POST" }),
    )
    expect(isJoined()).toBe(false)
    expect(hasCurrentCampaignSession()).toBe(false)
    expect(localStorage.getItem("lcw.verified-roles")).toBeNull()
    expect(localStorage.getItem("lcw.passkey-hint")).toBeNull()
    expect(localStorage.getItem("lcw.reservation")).toBeNull()
    // Everything else in the URL survives; a reload is an ordinary visit, not a second sign-out.
    expect(window.location.search).toBe("?invite=abc")
  })

  it.each([
    ["a refusal", () => vi.stubGlobal("fetch", signOutAnswers(429))],
    ["a server error", () => vi.stubGlobal("fetch", signOutAnswers(503))],
    [
      "a rejected request",
      () =>
        vi.stubGlobal(
          "fetch",
          vi.fn(async () => {
            throw new Error("offline")
          }),
        ),
    ],
  ])(
    "%s is a failed sign-out: nothing restores the session, and a reload asks again",
    async (_n, arm) => {
      arm()
      signedIn()
      window.history.replaceState(null, "", "/?signedout=1")

      expect(await completeSignOut()).toBe("failed")

      expect(isJoined()).toBe(false)
      expect(hasCurrentCampaignSession()).toBe(false)
      // The first session read the shell would make: no marker, so the surviving cookie is never asked.
      expect(await fetchSessionUser()).toBeNull()
      expect((fetch as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0])).toEqual([
        "/launch/api/auth/sign-out",
      ])
      expect(window.location.search).toBe("?signedout=1")
    },
  )

  it("a request that never answers fails at the deadline, aborting it", async () => {
    vi.useFakeTimers()
    let signal: AbortSignal | undefined
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        signal = init.signal ?? undefined
        return new Promise<Response>((_, reject) =>
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          ),
        )
      }),
    )
    signedIn()
    window.history.replaceState(null, "", "/?signedout=1")

    const outcome = completeSignOut({ timeoutMs: 5_000 })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await outcome).toBe("failed")
    expect(signal?.aborted).toBe(true)
    expect(window.location.search).toBe("?signedout=1")
  })

  it("a retry after a failure ends the session", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("throttled", { status: 429 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)
    signedIn()
    window.history.replaceState(null, "", "/?signedout=1")

    expect(await completeSignOut()).toBe("failed")
    expect(await completeSignOut()).toBe("done")
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(window.location.search).toBe("")
  })
})
