// The wallet's send turns, as the page gives them to the sdk.
import { createProver } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import type { PaymentEvent } from "../src/app/paymentStage"
import { heardTurns } from "../src/app/sendTurns"

describe("send turns", () => {
  it("tell the payment stage and the page's prover while a send waits for the last send's block", async () => {
    const heard: PaymentEvent[] = []
    const prover = createProver({ now: () => 0 })
    const turns = heardTurns(prover, { hear: (event) => heard.push(event) })
    const waiting: boolean[] = []
    const sent = await turns.turn(async (progress) => {
      progress.lastSendWait(true)
      waiting.push(prover.progress.get().waitingForLastSend)
      progress.lastSendWait(false)
      return "sent"
    })
    expect(sent).toBe("sent")
    expect(waiting).toEqual([true])
    expect(heard).toEqual([
      { kind: "lastSend", waiting: true },
      { kind: "lastSend", waiting: false },
    ])
  })
})
