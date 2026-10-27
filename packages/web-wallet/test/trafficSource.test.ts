import { beforeEach, describe, expect, it } from "vitest"
import { ONBOARDING_EVENT_PROPS } from "../../backend/zkmoney-api/src/routes/events"
import {
  ATTRIBUTION_TTL_MS,
  CHANNELS,
  TRAFFIC_SOURCES,
  attribution,
  captureLandingSource,
  firstInTab,
  landingAttribution,
  markTicketChannel,
} from "../src/lib/trafficSource"

const WALLET = "https://wallet.zk.money"

describe("attribution", () => {
  it.each([
    ["paylink", `${WALLET}/link#frag`],
    ["paylink", `${WALLET}/p#frag`],
    ["request_link", `${WALLET}/request#frag`],
    ["request_link", `${WALLET}/r#frag`],
    ["pay_page", `${WALLET}/pay/alice`],
    ["invite", `${WALLET}/?invite=k7mv2xq`],
    ["invite", `${WALLET}/?invite=@alice`],
    ["none", `${WALLET}/claim`],
    ["none", `${WALLET}/`],
    ["none", "not a url"],
  ])("reads channel %s from %s", (channel, url) => {
    expect(attribution(url, "").channel).toBe(channel)
  })

  it.each([
    ["email", `${WALLET}/claim?utm_source=email`, ""],
    ["x-ads", `${WALLET}/claim?utm_source=x-ads`, "https://t.co/abc"],
    ["other", `${WALLET}/claim?utm_source=newsletter`, "https://t.co/abc"],
    ["direct", `${WALLET}/claim?utm_source=direct`, ""],
    ["x-post", `${WALLET}/claim`, "https://x.com/someone/status/1"],
    ["x-post", `${WALLET}/claim`, "https://t.co/abc"],
    ["search", `${WALLET}/claim`, "https://www.google.co.uk/"],
    ["telegram", `${WALLET}/link`, "https://web.telegram.org/"],
    ["discord", `${WALLET}/link`, "https://discord.com/channels/1"],
    ["reddit", `${WALLET}/link`, "https://old.reddit.com/r/x"],
    ["other", `${WALLET}/link`, "https://example.com/"],
    ["direct", `${WALLET}/link`, "https://zk.money/"],
    ["direct", `${WALLET}/link`, "https://paylink.zk.money/"],
    ["direct", `${WALLET}/link`, ""],
    // paylink-web passes on the referrer it saw, since it becomes the wallet's referrer.
    ["x-post", `${WALLET}/link?ref=t.co#frag`, "https://paylink.zk.money/"],
  ])("reads source %s from %s with referrer %s", (source, url, referrer) => {
    expect(attribution(url, referrer).source).toBe(source)
  })
})

describe("captureLandingSource", () => {
  const visit = (path: string, at: number) => {
    window.history.replaceState(null, "", path)
    captureLandingSource(at)
    return landingAttribution()
  }

  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  it("keeps the landing after a redirect drops the query", () => {
    expect(visit("/?utm_source=x-ads", 0)).toEqual({ channel: "none", source: "x-ads" })
    window.history.replaceState(null, "", "/claim")
    expect(landingAttribution()).toEqual({ channel: "none", source: "x-ads" })
  })

  it("an untagged visit within the hour keeps the last tagged one, field by field", () => {
    visit("/link?utm_source=x-post#frag", 0)
    expect(visit("/claim", ATTRIBUTION_TTL_MS - 1)).toEqual({
      channel: "paylink",
      source: "x-post",
    })
    expect(visit("/request#frag", 10)).toEqual({ channel: "request_link", source: "x-post" })
  })

  it("an untagged visit does not extend the hour", () => {
    visit("/link#frag", 0)
    visit("/claim", ATTRIBUTION_TTL_MS - 1)
    expect(visit("/claim", ATTRIBUTION_TTL_MS)).toEqual({ channel: "none", source: "direct" })
  })

  it("a ticket offer upgrades the link's channel and keeps it", () => {
    visit("/link#frag", 0)
    markTicketChannel(5)
    expect(visit("/claim", 6)).toEqual({ channel: "ticket", source: "direct" })
  })
})

describe("firstInTab", () => {
  it("answers true once per name", () => {
    sessionStorage.clear()
    expect(firstInTab("a")).toBe(true)
    expect(firstInTab("a")).toBe(false)
    expect(firstInTab("b")).toBe(true)
  })
})

describe("the API keeps every value", () => {
  it.each([...ONBOARDING_EVENT_PROPS].filter(([, spec]) => "channel" in spec))(
    "%s",
    (_event, spec) => {
      const values = (key: string) => {
        const s = spec[key]
        return s?.kind === "enum" ? [...s.values] : []
      }
      expect(values("channel")).toEqual(expect.arrayContaining([...CHANNELS]))
      expect(values("source")).toEqual(expect.arrayContaining([...TRAFFIC_SOURCES]))
    },
  )
})
