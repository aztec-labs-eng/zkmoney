// The L1 endpoint of the wallet and the relayer. Both price a relay from a day of base fees, and
// anvil refuses eth_feeHistory for a block older than its last 2,048. A page it refuses is built
// from its blocks. Every other request and answer passes through unchanged.
import { createServer } from "node:http"
import { text } from "node:stream/consumers"

const port = Number(process.env.FEE_HISTORY_PROXY_PORT ?? 8547)
const anvil = process.env.ANVIL_URL ?? "http://127.0.0.1:8545"

const REFUSAL = "requested block range is out of bounds"
/** The most blocks anvil serves in one page. */
const MAX_BLOCKS = 1024
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }

const hex = (number) => `0x${number.toString(16)}`
const post = (body) =>
  fetch(anvil, { method: "POST", headers: { "content-type": "application/json" }, body })

/** Sends `calls` as one JSON-RPC batch and returns their results in order. */
async function batch(calls) {
  const request = calls.map(([method, params], id) => ({ jsonrpc: "2.0", id, method, params }))
  const answers = await (await post(JSON.stringify(request))).json()
  const results = []
  for (const { id, result } of answers) results[id] = result
  return results
}

/** The page anvil refuses, or undefined where the refusal stands. */
async function feeHistory([count, newest]) {
  const [newestBlock, info] = await batch([
    ["eth_getBlockByNumber", [newest, false]],
    ["anvil_nodeInfo", []],
  ])
  // Anvil passes a page that ends at or below the fork block on to the forked RPC.
  const fork = info.forkConfig.forkBlockNumber ?? -1
  const last = Number(newestBlock?.number)
  if (!(last > fork)) return undefined
  const first = Math.max(0, last - Math.min(Number(count), MAX_BLOCKS) + 1)
  // So one call reads the forked blocks, where a call for each would reach that RPC too.
  const [forked = { baseFeePerGas: [], gasUsedRatio: [] }] =
    first > fork ? [] : await batch([["eth_feeHistory", [hex(fork - first + 1), hex(fork), []]]])
  const start = Math.max(first, fork + 1)
  const length = last - start + 1
  // With the block after the newest, or the pending one when the newest is the head.
  const numbers = [...Array.from({ length: length + 1 }, (_, i) => hex(start + i)), "pending"]
  const answers = await batch(numbers.map((number) => ["eth_getBlockByNumber", [number, false]]))
  const blocks = answers.filter(Boolean).slice(0, length + 1)
  return {
    oldestBlock: hex(first),
    baseFeePerGas: [
      ...forked.baseFeePerGas.slice(0, -1),
      ...blocks.map(({ baseFeePerGas }) => baseFeePerGas),
    ],
    gasUsedRatio: [
      ...forked.gasUsedRatio,
      ...blocks.slice(0, -1).map(({ gasUsed, gasLimit }) => Number(gasUsed) / Number(gasLimit)),
    ],
  }
}

/** Anvil's answer to `body`, a call or a batch, with each page it refused filled in. */
async function fillRefused(body, answer) {
  const calls = new Map([JSON.parse(body)].flat().map((call) => [call.id, call]))
  const fill = async (reply) => {
    const { method, params } = calls.get(reply.id) ?? {}
    const isRefused = method === "eth_feeHistory" && reply.error?.message.includes(REFUSAL)
    // Blocks alone do not tell the rewards that percentiles ask for.
    if (!isRefused || params[2]?.length) return reply
    const result = await feeHistory(params)
    return result ? { jsonrpc: "2.0", id: reply.id, result } : reply
  }
  const replies = JSON.parse(answer)
  return JSON.stringify(
    Array.isArray(replies) ? await Promise.all(replies.map(fill)) : await fill(replies),
  )
}

const server = createServer(async (req, res) => {
  if (req.method === "OPTIONS") return res.writeHead(204, CORS).end()
  try {
    const body = await text(req)
    const response = await post(body)
    const answer = await response.text()
    const type = response.headers.get("content-type") ?? "application/json"
    const reply = answer.includes(REFUSAL) ? await fillRefused(body, answer) : answer
    res.writeHead(response.status, { ...CORS, "content-type": type }).end(reply)
  } catch (error) {
    res.writeHead(502, CORS).end(`${anvil}: ${error.cause?.message ?? error.message}`)
  }
}).listen(port, "127.0.0.1", () => console.log(`${anvil} on port ${server.address().port}`))
