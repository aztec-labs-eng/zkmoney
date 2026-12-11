import { afterEach, describe, expect, it, vi } from "vitest"
import { ONBOARDING_EVENT_PROPS } from "../../../backend/zkmoney-api/src/routes/events"
import { ATTRIBUTED_EVENTS } from "../../src/lib/analytics"
import {
  ATTRIBUTION_TTL_MS,
  CHANNELS,
  TRAFFIC_SOURCES,
  attribution,
  captureLanding,
} from "../../src/lib/trafficSource"

// The API drops a prop value it does not list, so a new channel or source must land there too.
it("every attributed event's channel and source survive the API's projection", () => {
  for (const event of ATTRIBUTED_EVENTS) {
    const spec = ONBOARDING_EVENT_PROPS.get(event) ?? {}
    for (const [key, values] of [
      ["channel", CHANNELS],
      ["source", TRAFFIC_SOURCES],
    ] as const) {
      const kept = spec[key]?.kind === "enum" ? [...spec[key].values] : []
      expect(kept, `${event}.${key}`).toEqual(expect.arrayContaining([...values]))
    }
  }
})

const X_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Twitter for iPhone/10.80"

describe("a visit handed out of an app's browser", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    window.history.replaceState(null, "", "/")
  })

  it("reads X's browser without a referrer as an X post", () => {
    expect(attribution("https://zk.money/", "", true).source).toBe("x-post")
    expect(attribution("https://zk.money/", "").source).toBe("direct")
    expect(attribution("https://zk.money/?utm_source=x-ads", "", true).source).toBe("x-ads")
    expect(attribution("https://zk.money/", "https://t.co/abc").source).toBe("x-post")
  })

  it("carries the source in the address the phone's browser opens", () => {
    vi.stubGlobal("navigator", { userAgent: X_IPHONE })
    window.history.replaceState({ idx: 3 }, "", "/onboarding?invite=abc")
    const landing = captureLanding(0)
    expect(landing.attribution().source).toBe("x-post")
    expect(window.location.search).toBe("?invite=abc&utm_source=x-post")
    expect(window.history.state).toEqual({ idx: 3 })
    expect(landing.withSource("https://zk.money/p?id=1#k")).toBe(
      "https://zk.money/p?id=1&utm_source=x-post#k",
    )
    expect(landing.withSource("https://zk.money/?utm_source=email")).toBe(
      "https://zk.money/?utm_source=email",
    )
  })

  it("carries a website landing's site channel, which a redirect to /claim drops", () => {
    vi.stubGlobal("navigator", { userAgent: X_IPHONE })
    window.history.replaceState(null, "", "/?via=site")
    Object.defineProperty(document, "referrer", { value: "https://zk.money/", configurable: true })
    const landing = captureLanding(0)
    expect(landing.attribution()).toEqual({ channel: "site", source: "x-post" })
    expect(landing.withSource("https://wallet.zk.money/claim")).toBe(
      "https://wallet.zk.money/claim?utm_source=x-post&via=site",
    )
    expect(landing.withSource("https://wallet.zk.money/claim?via=site")).toBe(
      "https://wallet.zk.money/claim?via=site&utm_source=x-post",
    )
  })

  it("carries a welcome-back landing's channel in place of the website's, with or without a paylink", () => {
    window.history.replaceState(null, "", "/?welcome-back&utm_source=email&via=site")
    const landing = captureLanding(0)
    expect(landing.attribution()).toEqual({ channel: "welcome_back", source: "email" })
    // The past-user check drops `welcome-back` from the address, which keeps `via=site`.
    expect(landing.withSource("https://wallet.zk.money/?utm_source=email&via=site")).toBe(
      "https://wallet.zk.money/?utm_source=email&via=welcome_back",
    )
    const handed = landing.withSource("https://wallet.zk.money/link#abc")
    expect(handed).toBe("https://wallet.zk.money/link?utm_source=email&via=welcome_back#abc")
    // The phone's browser holds no stored attribution.
    localStorage.removeItem("webwallet.attribution")
    window.history.replaceState(null, "", handed.slice("https://wallet.zk.money".length))
    expect(captureLanding(0).attribution()).toEqual({ channel: "welcome_back", source: "email" })
    localStorage.removeItem("webwallet.attribution")
  })
})

it("reads a link from zk.money's website as the site channel, keeping the visit's source", () => {
  expect(attribution("https://wallet.zk.money/?via=site", "https://zk.money/")).toEqual({
    channel: "site",
    source: "direct",
  })
  expect(attribution("https://wallet.zk.money/?ref=t.co&via=site", "https://zk.money/")).toEqual({
    channel: "site",
    source: "x-post",
  })
  expect(attribution("https://wallet.zk.money/?invite=abc&via=site", "").channel).toBe("invite")
  expect(attribution("https://wallet.zk.money/?welcome-back&via=site", "").channel).toBe(
    "welcome_back",
  )
})

it("reads a split bill's link as the split_link channel", () => {
  expect(attribution("https://wallet.zk.money/split#abc", "").channel).toBe("split_link")
})

it("reads an address it cannot parse as a direct visit to no link", () => {
  expect(attribution("not a url", "https://t.co/abc")).toEqual(attribution("https://zk.money/", ""))
})

describe("markTicket", () => {
  afterEach(() => localStorage.removeItem("webwallet.attribution"))

  it("files the landing under the ticket channel, which an untagged visit within the hour keeps", () => {
    window.history.replaceState(null, "", "/")
    const landing = captureLanding(1_000)
    landing.markTicket(1_000)
    expect(landing.attribution().channel).toBe("ticket")
    expect(captureLanding(1_000 + ATTRIBUTION_TTL_MS - 1).attribution().channel).toBe("ticket")
    expect(captureLanding(1_000 + ATTRIBUTION_TTL_MS).attribution().channel).toBe("none")
  })

  it("keeps a welcome-back visit's channel through the hour's later landings and its ticket", () => {
    window.history.replaceState(null, "", "/?welcome-back&via=site")
    captureLanding(1_000)
    for (const path of ["/?via=site", "/link"]) {
      window.history.replaceState(null, "", path)
      expect(captureLanding(2_000).attribution().channel).toBe("welcome_back")
    }
    const landing = captureLanding(2_000)
    landing.markTicket(2_000)
    expect(landing.attribution().channel).toBe("welcome_back")
  })
})
