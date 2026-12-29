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

describe("landing details", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.removeItem("webwallet.attribution")
    window.history.replaceState(null, "", "/")
  })

  it.each([
    ["", "", { source: "direct" }],
    ["", "https://reddit.com/r/privacy", { source: "reddit", referring_domain: "reddit.com" }],
    [
      "",
      "https://www.google.com/search?q=zk+money",
      { source: "search", referring_domain: "google.com" },
    ],
    ["?ref=t.co", "https://wallet.zk.money/", { source: "x-post" }],
    [
      "?ref=t.co",
      "https://github.com/org/repo",
      { source: "x-post", referring_domain: "github.com" },
    ],
    ["?utm_source=x-ads", "https://alice.reddit.com/", { source: "x-ads" }],
    ["?utm_content=0x" + "ab".repeat(20) + "&utm_medium=!!!", "", { source: "direct" }],
    ["?utm_campaign=" + "a".repeat(65), "not a URL", { source: "direct" }],
    [
      "?utm_source=x&utm_medium=+P+AID!+&utm_campaign=Welcome-Back-Dec26&utm_content=AD-VIDEO-A",
      "https://www.T.CO:8080/post?id=123#private",
      {
        source: "other",
        utm_medium: "paid",
        utm_campaign: "welcome-back-dec26",
        utm_content: "ad-video-a",
        referring_domain: "t.co",
      },
    ],
  ] as const)("projects %s from %s to approved values only", (query, referrer, expected) => {
    expect(attribution(`https://zk.money/${query}`, referrer)).toStrictEqual({
      channel: "none",
      ...expected,
    })
  })

  it("restores detail-only landings until the hour ends without renewing it on reload", () => {
    window.history.replaceState(null, "", "/?utm_content=ad-video-a")
    captureLanding(0)
    captureLanding(ATTRIBUTION_TTL_MS - 2)
    window.history.replaceState(null, "", "/login")
    expect(captureLanding(ATTRIBUTION_TTL_MS - 1).attribution()).toStrictEqual({
      channel: "none",
      source: "direct",
      utm_content: "ad-video-a",
    })
    expect(captureLanding(ATTRIBUTION_TTL_MS).attribution()).toStrictEqual({
      channel: "none",
      source: "direct",
    })
  })

  it("keeps campaign labels when reloading after routing removes the query but not the referrer", () => {
    vi.stubGlobal("document", { referrer: "https://www.google.com/search?q=private" })
    window.history.replaceState(null, "", "/?utm_source=x-ads&utm_campaign=launch")
    captureLanding(0)
    window.history.replaceState(null, "", "/claim")
    vi.stubGlobal("performance", { getEntriesByType: () => [{ type: "reload" }] })
    expect(captureLanding(1).attribution()).toStrictEqual({
      channel: "none",
      source: "search",
      utm_campaign: "launch",
      referring_domain: "google.com",
    })
  })

  it("carries approved UTM labels to a fresh browser without copying the referrer or mixing campaigns", () => {
    vi.stubGlobal("document", { referrer: "https://t.co/private" })
    window.history.replaceState(null, "", "/?utm_campaign=launch&utm_content=ad-video-a")
    const landing = captureLanding(0)
    const handed = landing.withSource("https://wallet.zk.money/link#key")
    expect(attribution(handed, "")).toStrictEqual({
      channel: "paylink",
      source: "x-post",
      utm_campaign: "launch",
      utm_content: "ad-video-a",
    })
    expect(new URL(handed).hash).toBe("#key")
    expect(handed).not.toContain("t.co")
    const tagged = "https://wallet.zk.money/?utm_source=email&utm_campaign=past-users"
    expect(landing.withSource(tagged)).toBe(tagged)
  })

  it("uses the reloaded URL's labels without filling gaps from a different tab's campaign", () => {
    const first = "/?utm_source=email&utm_campaign=launch"
    window.history.replaceState(null, "", first)
    captureLanding(0)
    window.history.replaceState(
      null,
      "",
      "/?utm_source=x-ads&utm_campaign=welcome-back-dec26&utm_medium=paid&utm_content=ad-video-a",
    )
    captureLanding(1)
    window.history.replaceState(null, "", first)
    vi.stubGlobal("performance", { getEntriesByType: () => [{ type: "reload" }] })
    expect(captureLanding(2).attribution()).toStrictEqual({
      channel: "none",
      source: "email",
      utm_campaign: "launch",
    })
  })

  it("does not mix creatives across campaigns or extend an earlier source with a detail-only tag", () => {
    window.history.replaceState(
      null,
      "",
      "/?utm_source=email&utm_campaign=launch&utm_content=ad-video-a",
    )
    captureLanding(0)
    window.history.replaceState(null, "", "/?utm_campaign=welcome-back-dec26")
    expect(captureLanding(1_000).attribution()).toStrictEqual({
      channel: "none",
      source: "email",
      utm_campaign: "welcome-back-dec26",
    })
    window.history.replaceState(null, "", "/login")
    expect(captureLanding(ATTRIBUTION_TTL_MS).attribution()).toStrictEqual({
      channel: "none",
      source: "direct",
    })
  })

  it("drops off-list values and unknown fields from stored attribution", () => {
    localStorage.setItem(
      "webwallet.attribution",
      JSON.stringify({
        channel: "site",
        source: "email",
        at: 0,
        utm_medium: "paid",
        utm_campaign: "alice",
        utm_content: {},
        referring_domain: "google.com/?q=private",
        session_id: "private",
      }),
    )
    expect(captureLanding(1).attribution()).toStrictEqual({
      channel: "site",
      source: "email",
      utm_medium: "paid",
    })
  })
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
