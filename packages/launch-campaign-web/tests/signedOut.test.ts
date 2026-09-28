// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { arrivedSignedOut, completeSignOut } from "../src/signedOut"
import { isJoined, setJoined } from "../src/mocks"
import {
  hasCurrentCampaignSession,
  rememberCampaignSession,
} from "../src/registration/campaignSession"

/** A request that answers only by being aborted. */
const hanging = () =>
  vi.fn(
    (_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        )
      }),
  )

afterEach(() => vi.unstubAllGlobals())

describe("arriving signed out", () => {
  it("reads only the wallet's marker", () => {
    expect(arrivedSignedOut("?signedout=1")).toBe(true)
    expect(arrivedSignedOut("?signedout=1&invite=abc")).toBe(true)
    expect(arrivedSignedOut("?signedout=0")).toBe(false)
    expect(arrivedSignedOut("?screen=queue")).toBe(false)
    expect(arrivedSignedOut("")).toBe(false)
  })
})

describe("completing the sign-out the wallet asked for", () => {
  beforeEach(() => {
    localStorage.clear()
    window.history.replaceState(null, "", "/")
  })

  it("ends the session, clears what the shell reads, and strips the marker", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)
    setJoined(true)
    rememberCampaignSession()
    window.history.replaceState(null, "", "/?signedout=1&invite=abc")

    expect(await completeSignOut()).toBe("done")

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/sign-out",
      expect.objectContaining({ method: "POST" }),
    )
    expect(isJoined()).toBe(false)
    // Nothing reads the cookie again until a new sign-in.
    expect(hasCurrentCampaignSession()).toBe(false)
    // Everything else in the URL survives; a reload is an ordinary visit, not a second sign-out.
    expect(window.location.search).toBe("?invite=abc")
  })

  it("a rejected request still lands signed out, and keeps the marker so a reload asks again", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline")
      }),
    )
    setJoined(true)
    rememberCampaignSession()
    window.history.replaceState(null, "", "/?signedout=1")

    expect(await completeSignOut()).toBe("failed")

    expect(isJoined()).toBe(false)
    expect(hasCurrentCampaignSession()).toBe(false)
    expect(window.location.search).toBe("?signedout=1")
  })

  it("a refusal is a failed sign-out too", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 500 })),
    )
    setJoined(true)
    window.history.replaceState(null, "", "/?signedout=1")

    expect(await completeSignOut()).toBe("failed")
    expect(window.location.search).toBe("?signedout=1")
  })

  it("a request that never answers is given up within the bound, not waited on", async () => {
    const fetchMock = hanging()
    vi.stubGlobal("fetch", fetchMock)
    setJoined(true)
    window.history.replaceState(null, "", "/?signedout=1")

    const started = Date.now()
    expect(await completeSignOut(50)).toBe("failed")
    expect(Date.now() - started).toBeLessThan(2_000)
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(init.signal?.aborted).toBe(true)
    expect(isJoined()).toBe(false)
    expect(window.location.search).toBe("?signedout=1")
  })

  it("marks an in-app sign-out that fails, so a reload asks the server again", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline")
      }),
    )
    setJoined(true)
    rememberCampaignSession()
    // The in-app "Pick a different tag" sign-out starts with no marker of its own in the URL.
    window.history.replaceState(null, "", "/?invite=abc")

    expect(await completeSignOut()).toBe("failed")

    expect(isJoined()).toBe(false)
    expect(hasCurrentCampaignSession()).toBe(false)
    expect(window.location.search).toBe("?invite=abc&signedout=1")
  })
})
