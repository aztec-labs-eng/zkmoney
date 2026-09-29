// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://launch.zk.money/"}
import { afterEach, describe, expect, it, vi } from "vitest"
import type { TrafficSource } from "../lib/traffic-source/constants"
import { captureInviteParam } from "../src/invites"
import {
  browserEscapeUrl,
  carryEscapeParams,
  currentBrowserEscapeUrl,
} from "../src/lib/browserEscapeUrl"
import {
  inviteArrivalCode,
  rememberInviteArrival,
  resetInviteArrivalForTests,
} from "../src/lib/inviteArrival"
import { resolveTrafficSource } from "../src/lib/trafficSource"

const visit = vi.hoisted(() => ({ source: "direct" as TrafficSource }))
vi.mock("../src/lib/trafficSource", async (orig) => ({
  ...(await orig<typeof import("../src/lib/trafficSource")>()),
  trafficSource: () => visit.source,
}))

const PAGE = "https://launch.zk.money/"
const inputs = (over: Partial<Parameters<typeof browserEscapeUrl>[0]> = {}) => ({
  href: PAGE,
  arrivalCode: null,
  cookies: "",
  source: "direct" as TrafficSource,
  ...over,
})

afterEach(() => {
  resetInviteArrivalForTests()
  visit.source = "direct"
  window.history.replaceState(null, "", "/")
  document.cookie = "lcw_invite=; path=/; max-age=0"
})

describe("browserEscapeUrl", () => {
  it("is the bare page for a direct visit with no invite", () => {
    expect(browserEscapeUrl(inputs())).toBe(PAGE)
  })

  it("carries the arrival code, which wins over a readable cookie", () => {
    expect(browserEscapeUrl(inputs({ arrivalCode: "bcd2345" }))).toBe(`${PAGE}?invite=bcd2345`)
    expect(browserEscapeUrl(inputs({ cookies: "a=1; lcw_invite=bcd2345" }))).toBe(
      `${PAGE}?invite=bcd2345`,
    )
    expect(
      browserEscapeUrl(inputs({ arrivalCode: "bcd2345", cookies: "lcw_invite=zzz9999" })),
    ).toBe(`${PAGE}?invite=bcd2345`)
  })

  it("carries every source but direct", () => {
    expect(browserEscapeUrl(inputs({ source: "x-post" }))).toBe(`${PAGE}?utm_source=x-post`)
    expect(browserEscapeUrl(inputs({ source: "invite" }))).toBe(`${PAGE}?utm_source=invite`)
    expect(browserEscapeUrl(inputs({ source: "x-post", arrivalCode: "bcd2345" }))).toBe(
      `${PAGE}?invite=bcd2345&utm_source=x-post`,
    )
  })

  it("ignores a malformed code or cookie", () => {
    expect(browserEscapeUrl(inputs({ arrivalCode: "hello" }))).toBe(PAGE)
    expect(browserEscapeUrl(inputs({ cookies: "lcw_invite=hello" }))).toBe(PAGE)
    expect(browserEscapeUrl(inputs({ arrivalCode: "hello", cookies: "lcw_invite=bcd2345" }))).toBe(
      `${PAGE}?invite=bcd2345`,
    )
  })

  it("keeps nothing else from the current address", () => {
    const href = `${PAGE}claim?user=u&pass=p&signedout=1&utm_medium=reminder#frag`
    expect(browserEscapeUrl(inputs({ href, source: "email" }))).toBe(
      `${PAGE}claim?utm_source=email`,
    )
  })

  it("keeps an invite the page arrived with even when no cookie can be read", () => {
    window.history.replaceState(null, "", "/?invite=bcd2345")
    captureInviteParam()
    expect(window.location.search).toBe("")
    expect(inviteArrivalCode()).toBe("bcd2345")
    // The server's HttpOnly cookie is invisible to script: an empty jar stands in for it.
    document.cookie = "lcw_invite=; path=/; max-age=0"
    visit.source = "invite"
    expect(currentBrowserEscapeUrl()).toBe(`${PAGE}?invite=bcd2345&utm_source=invite`)
  })

  // A later load of this browser: its own address carried no invite, and script cannot read the
  // server's HttpOnly cookie.
  const laterVisit = (arrivedAt: number) => {
    localStorage.setItem("lcw.invite-arrival", JSON.stringify({ code: "bcd2345", at: arrivedAt }))
  }

  it("carries the invite an earlier visit arrived with, but not into the sign-in request", () => {
    laterVisit(Date.now() - 29 * 24 * 60 * 60 * 1000)
    expect(currentBrowserEscapeUrl()).toBe(`${PAGE}?invite=bcd2345`)
    expect(inviteArrivalCode()).toBeNull()
  })

  it("drops an earlier visit's invite once the server's cookie would have expired", () => {
    laterVisit(Date.now() - 31 * 24 * 60 * 60 * 1000)
    expect(currentBrowserEscapeUrl()).toBe(PAGE)
  })

  it("prefers this load's invite over an earlier visit's", () => {
    laterVisit(Date.now())
    rememberInviteArrival("zzz9999")
    expect(currentBrowserEscapeUrl()).toBe(`${PAGE}?invite=zzz9999`)
  })

  it("remembers an arrival for later visits", () => {
    window.history.replaceState(null, "", "/?invite=bcd2345")
    captureInviteParam()
    const stored = JSON.parse(localStorage.getItem("lcw.invite-arrival") ?? "null")
    expect(stored.code).toBe("bcd2345")
  })

  it("reads the visit's source for the live page", () => {
    visit.source = "x-post"
    expect(currentBrowserEscapeUrl()).toBe(`${PAGE}?utm_source=x-post`)
  })

  it("does not remember a malformed arrival code", () => {
    window.history.replaceState(null, "", "/?invite=hello")
    captureInviteParam()
    expect(inviteArrivalCode()).toBeNull()
  })

  it.each(["x-post", "x-ads", "email", "invite"] as const)(
    "resolves back to the visit's source %s at the destination",
    (source) => {
      for (const arrivalCode of [null, "bcd2345"]) {
        const url = browserEscapeUrl(inputs({ source, arrivalCode }))
        for (const cookies of ["", "lcw_src=email"]) {
          expect(resolveTrafficSource({ url, referrer: "", cookies })).toBe(source)
        }
      }
    },
  )
})

describe("carryEscapeParams", () => {
  const escape = `${PAGE}?invite=bcd2345&utm_source=x-post`

  it("adds the escape's params beside the address's own, and the undo takes only those", () => {
    window.history.replaceState(null, "", "/claim?signedout=1")
    const undo = carryEscapeParams(escape)
    expect(window.location.search).toBe("?signedout=1&invite=bcd2345&utm_source=x-post")
    undo()
    expect(window.location.search).toBe("?signedout=1")
  })

  it("keeps a param that changed meanwhile, and one the address already had", () => {
    window.history.replaceState(null, "", "/?utm_source=email")
    const undo = carryEscapeParams(escape)
    expect(window.location.search).toBe("?utm_source=email&invite=bcd2345")
    window.history.replaceState(null, "", "/?utm_source=email&invite=zzz9999&foo=1")
    undo()
    expect(window.location.search).toBe("?utm_source=email&invite=zzz9999&foo=1")
  })

  it("leaves the address alone when the escape carries nothing", () => {
    window.history.replaceState(null, "", "/?signedout=1")
    carryEscapeParams(PAGE)()
    expect(window.location.search).toBe("?signedout=1")
  })
})
