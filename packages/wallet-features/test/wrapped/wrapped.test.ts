/** When the Wrapped pill shows, the X post it shares and the player's time label. */
import { describe, expect, it } from "vitest"
import copy from "../../src/wrapped/wrapped.copy"
import {
  playTime,
  selectWrappedShown,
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
