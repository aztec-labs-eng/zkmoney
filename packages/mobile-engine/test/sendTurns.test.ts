// The wallet's send turns, as the page gives them to the sdk.
import { describe, expect, it } from "vitest"
import type { PaymentEvent } from "../src/app/paymentStage"
import { heardTurns } from "../src/app/sendTurns"

describe("send turns", () => {
  it("tell the payment stage while a send waits for the last send's block", async () => {
    const heard: PaymentEvent[] = []
    const turns = heardTurns({ hear: (event) => heard.push(event) }, Date.now)
    const sent = await turns.turn(async (progress) => {
      progress.lastSendWait(true)
      progress.lastSendWait(false)
      return "sent"
    })
    expect(sent).toBe("sent")
    expect(heard).toEqual([
      { kind: "lastSend", waiting: true },
      { kind: "lastSend", waiting: false },
    ])
  })

  it("run one send at a time, in the order they were asked for", async () => {
    const turns = heardTurns({ hear: () => undefined }, Date.now)
    const order: string[] = []
    let release!: () => void
    const first = turns.turn(async () => {
      await new Promise<void>((resolve) => (release = resolve))
      order.push("first")
    })
    const second = turns.turn(() => Promise.resolve(void order.push("second")))
    await Promise.resolve()
    expect(order).toEqual([])
    release()
    await Promise.all([first, second])
    expect(order).toEqual(["first", "second"])
  })
})
