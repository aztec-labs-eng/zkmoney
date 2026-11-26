// The turns the wallet's sends take, one at a time, as the page gives them to the sdk.
import type { SendTurns } from "@obsidion/sdk"
import type { PaymentStage } from "./paymentStage"

/**
 * The page prover's turns, whose wait for the last send's block `stage` also hears, so the app can
 * say the payment waits for the last one rather than that it prepares.
 */
export function heardTurns(turns: SendTurns, stage: Pick<PaymentStage, "hear">): SendTurns {
  return {
    turn: (send) =>
      turns.turn((progress) =>
        send({
          stage: progress.stage,
          lastSendWait: (waiting) => {
            progress.lastSendWait(waiting)
            stage.hear({ kind: "lastSend", waiting })
          },
        }),
      ),
  }
}
