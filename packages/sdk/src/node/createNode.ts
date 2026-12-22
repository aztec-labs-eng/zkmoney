import { createAztecNodeClient, type AztecNode } from "@aztec-labs/aztec.js/node"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { makeFetch } from "@aztec-labs/foundation/json-rpc/client"
import { AZTEC_API_KEY_HEADER } from "@obsidion/core/constants"

export const NODE_INFO_TTL_MS = 5 * 60_000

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

export function createNode(url: string, apiKey?: string, batchWindowMS?: number): AztecNode {
  const retried = makeFetch([1, 2, 3], false)
  const fetch: typeof retried = apiKey
    ? (host, body, extraHeaders = {}, noRetry) =>
        retried(host, body, { ...extraHeaders, [AZTEC_API_KEY_HEADER]: apiKey }, noRetry)
    : retried

  return withNodeMemo(createAztecNodeClient(url, { fetch, batchWindowMS }))
}
