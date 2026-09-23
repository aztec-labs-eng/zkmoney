// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { arrivedSignedOut, completeSignOut } from "../src/signedOut"
import { isJoined, setJoined } from "../src/mocks"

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
    window.history.replaceState(null, "", "/?signedout=1&invite=abc")

    await completeSignOut()

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/sign-out",
      expect.objectContaining({ method: "POST" }),
    )
    expect(isJoined()).toBe(false)
    // Everything else in the URL survives; a reload is an ordinary visit, not a second sign-out.
    expect(window.location.search).toBe("?invite=abc")
  })

  it("still lands signed out when the request never answers", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline")
      }),
    )
    setJoined(true)
    window.history.replaceState(null, "", "/?signedout=1")

    await completeSignOut()

    expect(isJoined()).toBe(false)
    expect(window.location.search).toBe("")
  })
})
