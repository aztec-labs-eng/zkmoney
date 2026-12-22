import { createAztecNodeClient, type AztecNode } from "@aztec/aztec.js/node"
import { BlockNumber } from "@aztec/foundation/branded-types"
import { jsonStringify } from "@aztec/foundation/json-rpc"
import { makeFetch } from "@aztec/foundation/json-rpc/client"
import { AZTEC_API_KEY_HEADER } from "@obsidion/core/constants"
import { splitBatches, withApiKey, type RpcFetch } from "./batchFetch"

const NODE_INFO_TTL_MS = 5 * 60_000

function withNodeMemo(node: AztecNode): AztecNode {
  let cached: { at: number; info: Promise<unknown> } | null = null
  let genesis: Promise<unknown> | null = null

  const getNodeInfo = () => {
    if (cached && Date.now() - cached.at < NODE_INFO_TTL_MS) return cached.info
    const info = node.getNodeInfo()
    cached = { at: Date.now(), info }
    info.catch(() => {
      if (cached?.info === info) cached = null
    })
    return info
  }

  const getBlock = (...args: Parameters<AztecNode["getBlock"]>) => {
    if (args.length !== 1 || args[0] !== BlockNumber.ZERO) return node.getBlock(...args)
    if (genesis) return genesis
    const block = node.getBlock(BlockNumber.ZERO)
    genesis = block
    block.catch(() => {
      if (genesis === block) genesis = null
    })
    return block
  }

  return new Proxy(node, {
    get(target, property) {
      if (property === "getNodeInfo") return getNodeInfo
      if (property === "getBlock") return getBlock
      const value = Reflect.get(target, property)
      return typeof value === "function" ? value.bind(target) : value
    },
  }) as AztecNode
}

export function createSourceNode(url: string, apiKey?: string): AztecNode {
  const retried = makeFetch([1, 2, 3], false) as RpcFetch
  const keyed = apiKey ? withApiKey(retried, AZTEC_API_KEY_HEADER, apiKey) : retried
  const fetch = splitBatches(keyed, jsonStringify)
  return withNodeMemo(createAztecNodeClient(url, undefined, fetch as never))
}
