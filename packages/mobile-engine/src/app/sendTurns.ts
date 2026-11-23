// The turns the wallet's sends take, one at a time, as the page gives them to the sdk.
import { serialTurns, type SendTurns } from "@obsidion/sdk"
import type { PaymentStage } from "./paymentStage"

/**
 * The sdk's turns in call order, whose wait for the last send's block `stage` hears, so the app can
 * say the payment waits for the last one rather than that it prepares.
 */
export function heardTurns(stage: Pick<PaymentStage, "hear">): SendTurns {
  const turns = serialTurns()
  return {
    turn: (send) =>
      turns.turn((progress) =>
        send({
          stage: progress.stage,
          lastSendWait: (waiting) => stage.hear({ kind: "lastSend", waiting }),
        }),
      ),
  }
}
