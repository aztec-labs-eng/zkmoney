// How the page hears the wallet's sends: the turns they take, one at a time, and the node's answer.
import { bestEffortSync } from "@obsidion/core/errors"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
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

/**
 * `node`, which also tells `taken` the hash of each transaction it took. The sdk saves a
 * transaction's hash just before it uploads it, so only the node's answer says it has it.
 */
export function heardNode(node: AztecNode, taken: Pick<PaymentStage["taken"], "set">): AztecNode {
  const sendTx: AztecNode["sendTx"] = async (tx) => {
    await node.sendTx(tx)
    bestEffortSync("unknown", () => taken.set(tx.getTxHash().toString()), undefined)
  }
  return new Proxy(node, {
    get(target, property) {
      if (property === "sendTx") return sendTx
      const value: unknown = Reflect.get(target, property)
      // Bound to the target: the client underneath makes its methods as they are read.
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}
