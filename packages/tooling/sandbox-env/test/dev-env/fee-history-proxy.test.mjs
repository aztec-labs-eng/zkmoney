import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:http"
import { json } from "node:stream/consumers"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const script = fileURLToPath(
  new URL("../../scripts/dev-env/fee-history-proxy.mjs", import.meta.url),
)
const HEAD = 10_000
const REFUSAL = { code: -32602, message: "requested block range is out of bounds" }

const hex = (number) => `0x${number.toString(16)}`
const range = (first, last) => Array.from({ length: last - first + 1 }, (_, i) => first + i)
/** Every block has a base fee of its own, and each odd one is half full. */
const feeOf = (block) => hex(1_000_000 + block)
const pageOf = (first, last) => ({
  oldestBlock: hex(first),
  baseFeePerGas: range(first, last + 1).map(feeOf),
  gasUsedRatio: range(first, last).map((block) => (block % 2 ? 0.5 : 0)),
})

/** Anvil at block HEAD, which serves the fee history of its last `served` blocks. */
function answer({ method, params }, { served = 2_048, fork }) {
  if (method === "eth_chainId") return { result: "0x7a69" }
  if (method === "anvil_nodeInfo") {
    return { result: { forkConfig: { forkBlockNumber: fork ?? null } } }
  }
  if (method === "eth_getBlockByNumber") {
    const block = params[0] === "pending" ? HEAD + 1 : Number(params[0])
    if (block <= fork) return { error: { code: -32005, message: "rate limited" } }
    if (params[0] !== "pending" && block > HEAD) return { result: null }
    const gasUsed = hex(block % 2 ? 15_000_000 : 0)
    const gasLimit = hex(30_000_000)
    return { result: { number: hex(block), baseFeePerGas: feeOf(block), gasUsed, gasLimit } }
  }
  if (method === "eth_feeHistory") {
    const last = Number(params[1])
    const first = Math.max(0, last - Math.min(Number(params[0]), 1_024) + 1)
    if (last > HEAD || (first <= HEAD - served && !(last <= fork))) return { error: REFUSAL }
    return { result: pageOf(first, last) }
  }
  return { error: { code: -32601, message: "Method not found" } }
}

/** The proxy in front of that anvil. It answers a batch in the reverse order, as JSON-RPC allows. */
async function start(t, chain = {}) {
  const reply = (call) => ({ jsonrpc: "2.0", id: call.id, ...answer(call, chain) })
  const anvil = createServer(async (req, res) => {
    const body = await json(req)
    const replies = Array.isArray(body) ? body.map(reply).toReversed() : reply(body)
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" })
    res.end(JSON.stringify(replies))
  })
  anvil.listen(0, "127.0.0.1")
  await once(anvil, "listening")
  const anvilUrl = `http://127.0.0.1:${anvil.address().port}`
  const proxy = spawn(process.execPath, [script], {
    env: { ...process.env, FEE_HISTORY_PROXY_PORT: "0", ANVIL_URL: anvilUrl },
    stdio: ["ignore", "pipe", "inherit"],
  })
  t.after(() => {
    proxy.kill()
    anvil.close()
    anvil.closeAllConnections()
  })
  const [line] = await once(proxy.stdout, "data")
  return { anvil, anvilUrl, url: `http://127.0.0.1:${/port (\d+)/.exec(line)[1]}` }
}

const send = (url, body) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
const feeHistory = (count, newest, id = 1, percentiles = []) => ({
  jsonrpc: "2.0",
  id,
  method: "eth_feeHistory",
  params: [hex(count), hex(newest), percentiles],
})

for (const [name, { chain, count = 1_024, newest, first }] of Object.entries({
  "an old page": { newest: 5_000, first: 3_977 },
  "a page that would start before the chain": { newest: 700, first: 0 },
  "a page of a few blocks": { count: 3, newest: 10, first: 8 },
  "a page over the most blocks a call returns": { count: 5_000, newest: 5_000, first: 3_977 },
  "a page up to the head": { chain: { served: 100 }, newest: HEAD, first: 8_977 },
  "a page over a fork's first block, whose older blocks no call reads alone": {
    chain: { fork: 6_000 },
    newest: 6_300,
    first: 5_277,
  },
})) {
  test(`a refused page is built from its blocks: ${name}`, async (t) => {
    const { url } = await start(t, chain)
    const reply = await (await send(url, feeHistory(count, newest))).json()
    assert.deepEqual(reply, { jsonrpc: "2.0", id: 1, result: pageOf(first, newest) })
  })
}

test("in a batch, each refused page is filled in and every other answer stays", async (t) => {
  const { url } = await start(t)
  const calls = [
    { jsonrpc: "2.0", id: "chain", method: "eth_chainId", params: [] },
    feeHistory(1_024, 5_000, 7),
    feeHistory(1_024, HEAD, 8),
    feeHistory(1_024, 3_000, 9),
  ]
  const replies = await (await send(url, calls)).json()
  const byId = Object.fromEntries(replies.map(({ id, result }) => [id, result]))
  assert.deepEqual(byId, {
    chain: "0x7a69",
    7: pageOf(3_977, 5_000),
    8: pageOf(8_977, HEAD),
    9: pageOf(1_977, 3_000),
  })
})

test("every other request gets anvil's own answer", async (t) => {
  const { url, anvilUrl } = await start(t)
  for (const body of [
    feeHistory(1_024, HEAD),
    { jsonrpc: "2.0", id: 1, method: "eth_unknown", params: [] },
    [{ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }],
    // Refused, and the blocks do not tell the answer: one asks for rewards, one for a later block.
    feeHistory(1_024, 5_000, 1, [50]),
    feeHistory(1_024, HEAD + 1),
  ]) {
    const [direct, proxied] = await Promise.all([send(anvilUrl, body), send(url, body)])
    assert.equal(proxied.headers.get("content-type"), direct.headers.get("content-type"))
    assert.equal(await proxied.text(), await direct.text())
  }
})

test("a page on another origin may call it", async (t) => {
  const { url } = await start(t)
  const preflight = await fetch(url, { method: "OPTIONS" })
  assert.equal(preflight.ok, true)
  assert.equal(preflight.headers.get("access-control-allow-headers"), "*")
  for (const { headers } of [preflight, await send(url, feeHistory(1_024, 5_000))]) {
    assert.equal(headers.get("access-control-allow-origin"), "*")
  }
})

test("it answers 502 while anvil is down, and serves again once anvil is back", async (t) => {
  const { anvil, url } = await start(t)
  const { port } = anvil.address()
  const closed = once(anvil, "close")
  anvil.close()
  anvil.closeAllConnections()
  await closed
  assert.equal((await send(url, feeHistory(1_024, HEAD))).status, 502)
  anvil.listen(port, "127.0.0.1")
  await once(anvil, "listening")
  assert.equal((await send(url, feeHistory(1_024, HEAD))).status, 200)
})
