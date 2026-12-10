/**
 * Proves a send without submitting it. `ObsidionWallet.sendTx` proves and submits in one call and
 * has no option to stop between the two (upstream hook: a `submit: false` send that returns the
 * proven `Tx`). The wallet submits through the node it was built with, so the plugin builds it over
 * this node: while a capture runs, `sendTx` keeps the proven tx and throws {@link Captured}, which
 * ends the send before anything reaches the network.
 */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { Tx } from "@aztec-labs/stdlib/tx"

class Captured extends Error {
  constructor(readonly tx: Tx) {
    super("proven tx held for the broadcaster")
  }
}

export interface DeferringNode {
  node: AztecNode
  /** Runs `send`, which must end in one `sendTx`, and returns the tx it would have submitted. */
  capture(send: () => Promise<unknown>): Promise<Tx>
}

export function deferringNode(inner: AztecNode): DeferringNode {
  let held: { tx?: Tx } | undefined
  const node = new Proxy(inner, {
    get(target, property) {
      if (property === "sendTx" && held) {
        return async (tx: Tx) => {
          held!.tx = tx
          throw new Captured(tx)
        }
      }
      const value = Reflect.get(target, property)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  return {
    node,
    async capture(send) {
      if (held) throw new Error("one unshield is prepared at a time")
      const slot: { tx?: Tx } = {}
      held = slot
      try {
        await send()
      } catch (e) {
        if (slot.tx) return slot.tx
        throw e
      } finally {
        held = undefined
      }
      throw new Error("the send submitted nothing to capture")
    },
  }
}
