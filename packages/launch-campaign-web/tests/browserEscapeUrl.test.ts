// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://launch.zk.money/"}
import { afterEach, describe, expect, it, vi } from "vitest"
import type { TrafficSource } from "../lib/traffic-source/constants"
import { captureInviteParam } from "../src/invites"
import {
  browserEscapeUrl,
  carryEscapeParams,
  currentBrowserEscapeUrl,
  currentPhoneLinkUrl,
} from "../src/lib/browserEscapeUrl"
import {
  arrivalMark,
  captureEscapeArrival,
  reservationMark,
  resetEscapeArrivalForTests,
} from "../src/lib/escapeMark"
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

/** Shapes of published user agents, not device captures. */
const UA = {
  iosX: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Twitter for iPhone/10.80",
  iosSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  androidChrome:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36",
  androidWebView:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.71 Mobile Safari/537.36",
  macChrome:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
}
const useUserAgent = (userAgent: string) =>
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent)

afterEach(() => {
  vi.restoreAllMocks()
  resetEscapeArrivalForTests()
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

describe("the in-app card's mark", () => {
  it("marks the link from an app's browser with the app it is", () => {
    expect(
      browserEscapeUrl(inputs({ arrivalCode: "bcd2345", source: "x-post", inApp: "ios_x" })),
    ).toBe(`${PAGE}?invite=bcd2345&utm_source=x-post&via=in_app_card&in_app=ios_x`)
  })

  it("marks the live page's link only in an app's browser", () => {
    useUserAgent(UA.iosX)
    expect(currentBrowserEscapeUrl()).toBe(`${PAGE}?via=in_app_card&in_app=ios_x`)
    useUserAgent(UA.androidChrome)
    expect(currentBrowserEscapeUrl()).toBe(PAGE)
  })

  it("never copies a mark from the current address", () => {
    const href = `${PAGE}?via=in_app_card&in_app=ios_x`
    expect(browserEscapeUrl(inputs({ href }))).toBe(PAGE)
  })

  it("leaves the mark out on request, keeping the invite and the source", () => {
    useUserAgent(UA.androidWebView)
    visit.source = "x-post"
    rememberInviteArrival("bcd2345")
    expect(currentBrowserEscapeUrl({ marked: false })).toBe(
      `${PAGE}?invite=bcd2345&utm_source=x-post`,
    )
    expect(currentBrowserEscapeUrl()).toBe(
      `${PAGE}?invite=bcd2345&utm_source=x-post&via=in_app_card&in_app=android_other`,
    )
  })
})

describe("the laptop help card's phone link", () => {
  it("keeps the invite and the source, and marks the link for the phone", () => {
    useUserAgent(UA.macChrome)
    visit.source = "x-post"
    rememberInviteArrival("bcd2345")
    expect(currentPhoneLinkUrl()).toBe(`${PAGE}?invite=bcd2345&utm_source=x-post&via=phone_link`)
  })

  it("is the bare page plus the mark when there is no invite", () => {
    useUserAgent(UA.macChrome)
    expect(currentPhoneLinkUrl()).toBe(`${PAGE}?via=phone_link`)
  })

  it("keeps nothing else from the laptop's address", () => {
    useUserAgent(UA.macChrome)
    window.history.replaceState(null, "", "/?as=x-iphone&via=in_app_card&in_app=ios_x")
    expect(currentPhoneLinkUrl()).toBe(`${PAGE}?via=phone_link`)
  })
})

describe("captureEscapeArrival", () => {
  it("counts a phone that opened the laptop help card's link, and leaves the invite", () => {
    useUserAgent(UA.iosSafari)
    window.history.replaceState(null, "", "/?invite=bcd2345&via=phone_link")
    captureEscapeArrival()
    expect(arrivalMark()).toEqual({ via: "phone_link" })
    expect(reservationMark()).toEqual({ via: "phone_link" })
    expect(window.location.search).toBe("?invite=bcd2345")
  })

  it("counts no phone arrival on a laptop, and still removes the mark", () => {
    useUserAgent(UA.macChrome)
    window.history.replaceState(null, "", "/?via=phone_link")
    captureEscapeArrival()
    expect(arrivalMark()).toBeUndefined()
    expect(window.location.search).toBe("")
  })

  it("names no app on a phone arrival, whatever the link carried", () => {
    useUserAgent(UA.androidChrome)
    window.history.replaceState(null, "", "/?via=phone_link&in_app=ios_x")
    captureEscapeArrival()
    expect(arrivalMark()).toEqual({ via: "phone_link" })
    expect(window.location.search).toBe("")
  })

  it("in an app's browser the phone link opened, the way out marks the next load as an escape, not a phone link", () => {
    useUserAgent(
      "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.71 Mobile Safari/537.36",
    )
    window.history.replaceState(null, "", "/?via=phone_link")
    captureEscapeArrival()
    expect(arrivalMark()).toEqual({ via: "phone_link" })
    expect(currentBrowserEscapeUrl()).toBe(`${PAGE}?via=in_app_card&in_app=android_other`)
  })

  it("counts a load from the card's link outside an app's browser, and leaves the invite", () => {
    useUserAgent(UA.iosSafari)
    window.history.replaceState(null, "", "/?invite=bcd2345&via=in_app_card&in_app=ios_x")
    captureEscapeArrival()
    expect(arrivalMark()).toEqual({ via: "in_app_card", in_app: "ios_x" })
    expect(reservationMark()).toEqual({ via: "in_app_card", in_app: "ios_x" })
    expect(window.location.search).toBe("?invite=bcd2345")
    captureInviteParam()
    expect(inviteArrivalCode()).toBe("bcd2345")
  })

  it("counts an arrival in Chrome on Android, X's way out there", () => {
    useUserAgent(UA.androidChrome)
    window.history.replaceState(null, "", "/?via=in_app_card&in_app=android_x")
    captureEscapeArrival()
    expect(arrivalMark()).toEqual({ via: "in_app_card", in_app: "android_x" })
    expect(window.location.search).toBe("")
  })

  it("counts the arrival without an app it cannot name", () => {
    useUserAgent(UA.iosSafari)
    window.history.replaceState(null, "", "/?via=in_app_card&in_app=bogus")
    captureEscapeArrival()
    expect(arrivalMark()).toEqual({ via: "in_app_card" })
    expect(window.location.search).toBe("")
  })

  it("counts nothing in an app's browser", () => {
    useUserAgent(UA.iosX)
    window.history.replaceState(null, "", "/?via=in_app_card&in_app=ios_x")
    captureEscapeArrival()
    expect(arrivalMark()).toBeUndefined()
    expect(reservationMark()).toBeUndefined()
    expect(window.location.search).toBe("")
  })

  it("counts nothing for an unknown via, and removes it", () => {
    useUserAgent(UA.iosSafari)
    window.history.replaceState(null, "", "/?via=other&in_app=android_other")
    captureEscapeArrival()
    expect(arrivalMark()).toBeUndefined()
    expect(reservationMark()).toBeUndefined()
    expect(window.location.search).toBe("")
  })

  it("removes a lone in_app and keeps the rest of the address", () => {
    useUserAgent(UA.iosSafari)
    window.history.replaceState(null, "", "/claim?foo=1&in_app=ios_x#frag")
    captureEscapeArrival()
    expect(arrivalMark()).toBeUndefined()
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      "/claim?foo=1#frag",
    )
  })

  it("leaves an unmarked address alone", () => {
    useUserAgent(UA.iosSafari)
    window.history.replaceState(null, "", "/?invite=bcd2345")
    const replace = vi.spyOn(window.history, "replaceState")
    captureEscapeArrival()
    expect(replace).not.toHaveBeenCalled()
    expect(arrivalMark()).toBeUndefined()
  })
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
