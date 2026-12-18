// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { QueryState, SpotAsset } from "@obsidion/front-core/headless"
import { walletAssets } from "../../../src/flows/invest/useInvest"

const ETH = { id: "eth" } as SpotAsset
const read = (state: Partial<QueryState<readonly SpotAsset[]>>) =>
  ({ refreshing: false, ...state } as QueryState<readonly SpotAsset[]>)

describe("walletAssets", () => {
  it("is unread while the assets' read is out", () => {
    expect(walletAssets(true, read({ status: "pending" }))).toBeUndefined()
  })

  it("is the assets once read", () => {
    expect(walletAssets(true, read({ status: "ready", value: [ETH] }))).toEqual([ETH])
  })

  it.each([
    ["a Session that cannot invest", false, read({ status: "pending" })],
    ["a failed read", true, read({ status: "failed", error: new Error("rpc") })],
  ])("is none for %s, so Wallet lists everything", (_, canInvest, state) => {
    expect(walletAssets(canInvest, state)).toEqual([])
  })
})
