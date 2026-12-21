/** When the Wrapped pill shows, the X post it shares, the time label and the depths it reports. */
import { describe, expect, it } from "vitest"
import copy from "../../src/wrapped/wrapped.copy"
import {
  depthsReached,
  playTime,
  selectWrappedShown,
  wrappedPostText,
  wrappedPostUrl,
  type WrappedCampaign,
} from "../../src/wrapped/wrapped"

const campaign: WrappedCampaign = {
  endsAt: Date.UTC(2027, 0, 15),
  videoUrl: "https://cdn.example/wrapped.mp4",
  posterUrl: "/poster.png",
  stillAt: 1.25,
  shareUrl: "https://zk.money/wrapped",
}
const showing = { now: Date.UTC(2026, 11, 17), dismissed: false, noticeShown: false }

describe("selectWrappedShown", () => {
  it("shows while the campaign runs with a video and nothing holds its place", () => {
    expect(selectWrappedShown(campaign, showing)).toBe(true)
  })

  it.each([
    ["the campaign has no video yet", { ...campaign, videoUrl: "" }, showing],
    ["the end date has come", campaign, { ...showing, now: campaign.endsAt }],
    ["this device dismissed it", campaign, { ...showing, dismissed: true }],
    ["a keep-open notice shows", campaign, { ...showing, noticeShown: true }],
  ])("hides when %s", (_, given, input) => {
    expect(selectWrappedShown(given, input)).toBe(false)
  })
})

describe("wrappedPostUrl", () => {
  it("opens X's composer with the post and the campaign's page", () => {
    const url = new URL(wrappedPostUrl(campaign, copy.post))
    expect(url.origin + url.pathname).toBe("https://x.com/intent/post")
    expect(url.searchParams.get("text")).toBe(copy.post)
    expect(url.searchParams.get("url")).toBe(campaign.shareUrl)
  })
})

describe("wrappedPostText", () => {
  it("ends the post with the campaign's page, since the share sheet has no link field", () => {
    expect(wrappedPostText(campaign, copy.post)).toBe(`${copy.post} ${campaign.shareUrl}`)
  })
})

describe("depthsReached", () => {
  it.each([
    ["the start", 0, [], []],
    ["just short of a quarter", 0.24, [], []],
    ["a quarter", 0.25, [], ["25"]],
    ["a depth already sent", 0.6, ["25"], ["50"]],
    ["several depths in one step", 0.8, [], ["25", "50", "75"]],
    ["the end", 1, ["25", "50", "75"], ["100"]],
    ["the end, every depth sent", 1, ["25", "50", "75", "100"], []],
  ] as const)("at %s reports the depths passed and not sent", (_, played, sent, reached) => {
    expect(depthsReached(played, new Set(sent))).toEqual(reached)
  })
})

describe("playTime", () => {
  it.each([
    [0, "0:00"],
    [12.9, "0:12"],
    [23, "0:23"],
    [75, "1:15"],
    [-1, "0:00"],
  ])("reads %s seconds as %s", (seconds, label) => {
    expect(playTime(seconds)).toBe(label)
  })
})
