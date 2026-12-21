// @vitest-environment node
import { describe, expect, it } from "vitest"
import { ETH_IN_INVESTMENTS, walletNews } from "../../src/notifications/walletNews"

describe("walletNews", () => {
  it.each([
    ["no investing asset is listed", undefined, []],
    ["the list is empty", [], []],
    ["an investing asset is listed", ["eth"], [ETH_IN_INVESTMENTS]],
  ])("announces ETH in Investments only where %s", (_, listed, news) => {
    expect(walletNews(listed, false)).toEqual(news)
  })

  it("announces nothing once this device opened Investments", () => {
    expect(walletNews(["eth"], true)).toEqual([])
  })
})
