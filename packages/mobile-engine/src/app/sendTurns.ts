// The turns the wallet's sends take, one at a time, as the page gives them to the sdk.
import { serialTurns, type SendTurns } from "@obsidion/sdk"
import type { PaymentStage } from "./paymentStage"

/**
 * `turns`, whose wait for the last send's block `stage` hears too, so the app can say the payment
 * waits for the last one rather than that it prepares.
 */
export function heardTurns(
  stage: Pick<PaymentStage, "hear">,
  turns: SendTurns = serialTurns(),
): SendTurns {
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
