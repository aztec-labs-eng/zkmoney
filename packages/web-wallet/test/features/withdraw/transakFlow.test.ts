/** The Transak screen flow: which widget message names the order, and what an ended screen drops. */
import { describe, expect, it } from "vitest"
import { getAddress } from "viem"
import type { TransakRampClient } from "@obsidion/front-core"
import type { TransakOrder } from "../../../src/features/withdraw/transak"
import {
  openTransakFlow,
  transakTransition,
} from "../../../src/features/withdraw/WithdrawTransakScreen/transakFlow"

const order = (orderId: string): TransakOrder => ({
  orderId,
  depositAddress: getAddress("0x0732ef3536b1b3b735dbef97fa02abc97c78e329"),
  cryptoAmount: 0.005,
})

describe("transakTransition", () => {
  it("keeps the first order and ignores every widget message after it", () => {
    const first = transakTransition({}, { type: "widget", parsed: order("a-1") })
    const later = transakTransition(first, { type: "widget", parsed: order("b-2") })
    expect(transakTransition(later, { type: "widget", parsed: "incomplete" })).toEqual({
      order: order("a-1"),
    })
  })

  it("clears an incomplete message once a complete order arrives", () => {
    const incomplete = transakTransition({}, { type: "widget", parsed: "incomplete" })
    expect(incomplete.failed).toBe("incomplete")
    expect(transakTransition(incomplete, { type: "widget", parsed: order("a-1") })).toEqual({
      order: order("a-1"),
    })
  })
})

describe("openTransakFlow", () => {
  it("drops a session that lands after the screen ended", async () => {
    let land: (url: string) => void = () => {}
    const ramp: TransakRampClient = {
      openSession: () => new Promise((resolve) => (land = resolve)),
      readOrder: async () => ({}),
    }
    const flow = openTransakFlow(ramp, new EventTarget())
    const ended = new AbortController()
    flow.start(ended.signal)
    ended.abort()
    land("https://global-stg.transak.com/?session=1")
    await Promise.resolve()
    expect(flow.state.get()).toEqual({})
  })
})
