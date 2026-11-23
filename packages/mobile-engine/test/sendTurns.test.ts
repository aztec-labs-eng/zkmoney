// The wallet's send turns, as the page gives them to the sdk.
import { ProvingStage } from "@obsidion/core/types"
import { createProver } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import type { PaymentEvent } from "../src/app/paymentStage"
import { heardTurns } from "../src/app/sendTurns"

describe("send turns", () => {
  it("tell the payment stage while a send waits for the last send's block", async () => {
    const heard: PaymentEvent[] = []
    const turns = heardTurns({ hear: (event) => heard.push(event) })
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

  it("tell the page's prover the wait and the send's stages too", async () => {
    const prover = createProver({ now: () => 7 })
    const turns = heardTurns({ hear: () => undefined }, prover)
    let waiting: boolean | undefined
    await turns.turn(async (progress) => {
      progress.lastSendWait(true)
      waiting = prover.progress.get().waitingForLastSend
      progress.lastSendWait(false)
      progress.stage(ProvingStage.Mining, "send-1")
    })
    expect(waiting).toBe(true)
    expect(prover.progress.get()).toMatchObject({
      waitingForLastSend: false,
      stages: { "send-1": { stage: ProvingStage.Mining, at: 7 } },
    })
  })

  it("run one send at a time, in the order they were asked for", async () => {
    const turns = heardTurns({ hear: () => undefined })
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
