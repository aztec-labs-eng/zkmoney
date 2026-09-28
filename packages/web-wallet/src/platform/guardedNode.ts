// The hard stop on sends for a refused session: the one node object the app builds is wrapped so
// that, once refused, `sendTx` rejects whatever helper reached it. Reads keep passing.
import type { AztecNode } from "@aztec/aztec.js/node"
import { SessionRefusedError } from "@obsidion/front-core"

export function guardNode<T extends Pick<AztecNode, "sendTx">>(
  node: T,
  isRefused: () => boolean,
): T {
  return new Proxy(node, {
    get(target, prop, receiver) {
      if (prop === "sendTx") {
        return (...args: unknown[]) =>
          isRefused()
            ? Promise.reject(new SessionRefusedError())
            : (target.sendTx as (...a: unknown[]) => Promise<void>)(...args)
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}
