// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fetchSessionUser } from "../src/auth"
import { isJoined, setJoined } from "../src/mocks"
import {
  hasCurrentCampaignSession,
  rememberCampaignSession,
} from "../src/registration/campaignSession"
import { arrivedSignedOut, completeSignOut, stripSignedOutParam } from "../src/signedOut"

afterEach(() => vi.unstubAllGlobals())

describe("arriving signed out", () => {
  it("reads only the wallet's marker", () => {
    expect(arrivedSignedOut("?signedout=1")).toBe(true)
    expect(arrivedSignedOut("?signedout=1&invite=abc")).toBe(true)
    expect(arrivedSignedOut("?signedout=0")).toBe(false)
    expect(arrivedSignedOut("?joined=1")).toBe(false)
    expect(arrivedSignedOut("")).toBe(false)
  })

  it("stripping the marker keeps the rest of the URL", () => {
    window.history.replaceState(null, "", "/?signedout=1&invite=abc#x")
    stripSignedOutParam()
    expect(window.location.search).toBe("?invite=abc")
    expect(window.location.hash).toBe("#x")
  })
})

describe("completing the sign-out the wallet asked for", () => {
  /** A signed-in campaign: the joined flag, the session marker, and a cookie the server still honours. */
  const signedIn = () => {
    rememberCampaignSession()
    setJoined(true)
  }
  const sessionAnswer = () =>
    new Response(JSON.stringify({ user: { id: "u1", handle: "alice", image: null } }), {
      status: 200,
    })
  /** A backend whose sign-out answers `signOut`, and whose get-session still knows the user. */
  const backend = (signOut: () => Promise<Response>) =>
    vi.fn(async (url: string) => (url.endsWith("/sign-out") ? signOut() : sessionAnswer()))

  beforeEach(() => {
    localStorage.clear()
    window.history.replaceState(null, "", "/?signedout=1")
  })

  it("ends the session and clears what the shell reads", async () => {
    const fetchMock = backend(async () => new Response("{}", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)
    signedIn()

    expect(await completeSignOut()).toBe("done")

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/sign-out",
      expect.objectContaining({ method: "POST" }),
    )
    expect(isJoined()).toBe(false)
    expect(hasCurrentCampaignSession()).toBe(false)
    // The marker is the gate's to drop once the sign-out has landed.
    expect(window.location.search).toBe("?signedout=1")
  })

  it("an HTTP error is a failed sign-out, and nothing restores the session meanwhile", async () => {
    const fetchMock = backend(async () => new Response("unavailable", { status: 503 }))
    vi.stubGlobal("fetch", fetchMock)
    signedIn()

    expect(await completeSignOut()).toBe("failed")

    expect(isJoined()).toBe(false)
    expect(hasCurrentCampaignSession()).toBe(false)
    // The shell's first session read, were it to mount: the cookie the server still honours is not
    // asked about, so the signed-in queue cannot come back.
    expect(await fetchSessionUser()).toBeNull()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/auth/sign-out"])
  })

  it("a retry after the failure lands the sign-out", async () => {
    const answers = [
      async () => new Response("throttled", { status: 429 }),
      async () => new Response("{}", { status: 200 }),
    ]
    const fetchMock = backend(() => answers.shift()!())
    vi.stubGlobal("fetch", fetchMock)
    signedIn()

    expect(await completeSignOut()).toBe("failed")
    expect(await completeSignOut()).toBe("done")
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(hasCurrentCampaignSession()).toBe(false)
  })

  it("a request that never leaves is a failed sign-out too", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline")
      }),
    )
    signedIn()

    expect(await completeSignOut()).toBe("failed")
    expect(isJoined()).toBe(false)
    expect(hasCurrentCampaignSession()).toBe(false)
  })

  it("a request that never answers is bounded, then failed", async () => {
    const fetchMock = vi.fn(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(new Error("aborted")))
        }),
    )
    vi.stubGlobal("fetch", fetchMock)
    signedIn()

    expect(await completeSignOut({ timeoutMs: 20 })).toBe("failed")
    expect(fetchMock.mock.calls[0]![1].signal.aborted).toBe(true)
    expect(hasCurrentCampaignSession()).toBe(false)
  })
})
