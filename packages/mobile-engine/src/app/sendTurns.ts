// The page's prover: the turns the wallet's sends take, one at a time, as the page gives them to
// the sdk, and the user flow each payment runs as.
import { createProver, type Prover } from "@obsidion/front-core/headless"
import type { PaymentStage } from "./paymentStage"

/**
 * The page's one prover, whose turns run in call order and whose wait for the last send's block
 * `stage` hears, so the app can say the payment waits for the last one rather than that it prepares.
 */
export function heardTurns(stage: Pick<PaymentStage, "hear">, now: () => number): Prover {
  const prover = createProver({ now })
  let waiting = false
  prover.progress.subscribe(() => {
    const { waitingForLastSend } = prover.progress.get()
    if (waitingForLastSend === waiting) return
    waiting = waitingForLastSend
    stage.hear({ kind: "lastSend", waiting })
  })
  return prover
}
