// The v5 source node's client. The pinned commit's `createNode` cannot cap a request's size, so the
// adapter builds the client itself, as `createNode` does, with each batch split by `splitBatches`.
import { createAztecNodeClient, type AztecNode } from "@aztec/aztec.js/node"
import { BlockNumber } from "@aztec/foundation/branded-types"
import { jsonStringify } from "@aztec/foundation/json-rpc"
import { makeFetch } from "@aztec/foundation/json-rpc/client"
import { AZTEC_API_KEY_HEADER } from "@obsidion/core/constants"
import { splitBatches, withApiKey, type RpcFetch } from "./batchFetch"

/** How long the client reuses one `getNodeInfo` answer, as in the pinned commit's `createNode`. */
const NODE_INFO_TTL_MS = 5 * 60_000

/**
 * Serves `getNodeInfo` from one answer for a while, and the genesis block from one answer. A copy
 * of `withNodeMemo` in the pinned commit's `packages/sdk/src/node/createNode.ts`, which that commit
 * does not export.
 */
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

  // Options change the block's shape, so only the bare read is held.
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
      // Bind to the target, never the proxy: the client underneath is itself a proxy.
      return typeof value === "function" ? value.bind(target) : value
    },
  }) as AztecNode
}

/**
 * A client of the v5 node at `url`, with `apiKey` on every request when given. Each request body
 * is at most `MAX_REQUEST_BYTES`, and each request is retried as the client's default fetch
 * retries, with or without a key.
 */
export function createSourceNode(url: string, apiKey?: string): AztecNode {
  // The fetch the node client uses when it is given none.
  const retried = makeFetch([1, 2, 3], false) as RpcFetch
  const keyed = apiKey ? withApiKey(retried, AZTEC_API_KEY_HEADER, apiKey) : retried
  const fetch = splitBatches(keyed, jsonStringify)
  return withNodeMemo(createAztecNodeClient(url, undefined, fetch as never))
}
