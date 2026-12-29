/** An arrived deposit's notification opens where its money landed. */
import { describe, expect, it } from "vitest"
import type { NotificationEntry } from "@obsidion/front-core/headless"
import { notificationLanding } from "../../../src/flows/notifications/notificationLanding"

const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2"
const ASSETS = [{ id: "eth", held: { underlying: WETH } }] as never

const deposit = (landing?: { settlesIn?: string }) =>
  ({
    target: {
      type: "bridge.txDetail",
      bridgeKind: "deposit",
      sourceId: "0xd3",
      ...(landing ? { landing } : {}),
    },
  } as Pick<NotificationEntry, "target">)

describe("notificationLanding", () => {
  it("opens the investing asset a deposit settled in, matched in any case", () => {
    expect(notificationLanding(deposit({ settlesIn: WETH }), ASSETS)).toEqual({ asset: "eth" })
    expect(notificationLanding(deposit({ settlesIn: WETH.toUpperCase() }), ASSETS)).toEqual({
      asset: "eth",
    })
  })

  it("opens Wallet for a deposit in any other token, or where nothing can be invested", () => {
    expect(notificationLanding(deposit({ settlesIn: "0xdai" }), ASSETS)).toBe("wallet")
    expect(notificationLanding(deposit({}), ASSETS)).toBe("wallet")
    expect(notificationLanding(deposit({ settlesIn: WETH }), [])).toBe("wallet")
  })

  it("names no landing for an entry without one, or while the assets are unread", () => {
    expect(notificationLanding(deposit(), ASSETS)).toBeUndefined()
    expect(notificationLanding(deposit({ settlesIn: WETH }), undefined)).toBeUndefined()
  })
})
