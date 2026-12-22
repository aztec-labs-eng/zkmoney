import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"

export function withholdingNode(node: AztecNode) {
  const effects = new Set<string>()
  const messages = new Set<string>()
  const hold = (held: Set<string>, key: string) => {
    held.add(key)
    return () => void held.delete(key)
  }
  const over: Partial<AztecNode> = {
    getTxEffect: async (hash) =>
      effects.has(hash.toString()) ? undefined : node.getTxEffect(hash),
    getL1ToL2MessageIndex: async (message) =>
      messages.has(message.toString()) ? undefined : node.getL1ToL2MessageIndex(message),
    getL1ToL2MessageMembershipWitness: async (block, message) =>
      messages.has(message.toString())
        ? undefined
        : node.getL1ToL2MessageMembershipWitness(block, message),
  }
  return {
    node: new Proxy(node, {
      get: (target, key) => Reflect.get(key in over ? over : target, key) as unknown,
    }),
    withholdEffect: (txHash: string) => hold(effects, txHash),
    withholdMessage: (messageKey: string) =>
      hold(messages, Fr.fromHexString(messageKey).toString()),
  }
}
