import { createServer, get } from "node:http"
import { oxideManifestEntries } from "@obsidion/core/oxide"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { appendFileSync } from "node:fs"
import { resolve } from "node:path"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  type Address,
  type Hex,
} from "viem"
import { generatePrivateKey, mnemonicToAccount, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import {
  ChainCoordinator,
  Once,
  SerialQueue,
  SuiteLifecycle,
  assertSafeChainDrift,
} from "@obsidion/e2e-harness/coordinator"
import { findSuite } from "@obsidion/e2e-harness/manifest"
import { depositThroughPortal } from "../../src/sandbox/depositRail.js"

const execFileAsync = promisify(execFile)
const dir = process.env.E2E_RUN_DIR!
const runKey = process.env.E2E_RUN_KEY!
const controlKey = process.env.E2E_CONTROL_KEY!
if (!dir || !runKey || !controlKey)
  throw new Error("Shared E2E coordinator requires a run directory, identity and control key")
const nodeUrl = "http://127.0.0.1:8080"
const l1Url = "http://127.0.0.1:8545"
const node = createAztecNodeClient(nodeUrl)
// viem's 4s default receipt poll would hold every queued treasury send for a full poll.
const publicClient = createPublicClient({
  chain: foundry,
  transport: http(l1Url),
  pollingInterval: 100,
})
if ((await publicClient.getChainId()) !== 31337)
  throw new Error("Fixture service requires Anvil chain 31337")
// The deployer (anvil #0) mints the token; the treasury (anvil #7) is the coordinator's own signer,
// so every per-suite send comes from a key nothing else in the sandbox touches.
const owner = mnemonicToAccount(ANVIL_TEST_MNEMONIC)
const treasury = mnemonicToAccount(ANVIL_TEST_MNEMONIC, { addressIndex: 7 })
const treasuryClient = createWalletClient({
  account: treasury,
  chain: foundry,
  transport: http(l1Url),
})
const TREASURY_POOL = 10_000_000n * 10n ** 18n
const abi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function approve(address spender, uint256 amount) returns (bool)",
])
const manifest = await (await fetch("http://127.0.0.1:8083/oxide/sandbox.json")).json()
const deployment = oxideManifestEntries(manifest).at(-1)!
const token = deployment.token as Address
const portal = deployment.portal as Address
const contexts = new Map<string, { privateKey: Hex; recipient: Address }>()
const treasuryQueue = new SerialQueue()
const once = new Once()
const log = (value: object) =>
  appendFileSync(
    resolve(dir, "coordinator.jsonl"),
    JSON.stringify({ time: new Date().toISOString(), ...value }) + "\n",
  )

async function debug(method: string, params: unknown[] = []) {
  const response = await fetch(nodeUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: `nodeDebug_${method}`, params }),
    signal: AbortSignal.timeout(60_000),
  })
  const data = await response.json()
  if (!response.ok || data.error) {
    if (method === "mineBlock" && /runBuild returned undefined/.test(JSON.stringify(data))) return
    throw new Error(`nodeDebug_${method}: ${JSON.stringify(data)}`)
  }
}

const chain = new ChainCoordinator(
  {
    block: () => node.getBlockNumber(),
    mine: () => debug("mineBlock"),
    warp: (seconds) => debug("warpL2TimeAtLeastBy", [seconds]),
  },
  undefined,
  Number(process.env.E2E_JUMP_DEADLINE_MS ?? 180_000),
)
const lifecycle = new SuiteLifecycle(chain)

async function health() {
  await Promise.all(
    // Account service uses 5060, which WHATWG fetch reserves as an unsafe browser port.
    [8083, 5060, 5070, 5090].map(
      (port) =>
        new Promise<void>((resolve, reject) => {
          const request = get(`http://127.0.0.1:${port}/health`, (response) => {
            response.resume()
            if (response.statusCode === 200) resolve()
            else reject(new Error(`Unhealthy service on ${port}: ${response.statusCode}`))
          })
          request.setTimeout(5000, () => request.destroy(new Error(`Health timeout: ${port}`)))
          request.once("error", reject)
        }),
    ),
  )
  // The bracket keeps a wrapper whose argv carries this literal from matching as the relayer.
  await execFileAsync("pgrep", ["-f", "[o]xide-relayer/dest/bin/oxide-relayer.js"])
  const header = (await node.getBlockData("latest"))?.header
  if (!header) throw new Error("Node has no latest block")
  const timestamp = Number(header.globalVariables.timestamp)
  const drift = assertSafeChainDrift(timestamp, Math.floor(Date.now() / 1000))
  return { runKey, block: await node.getBlockNumber(), timestamp, drift }
}

async function confirmed(suite: string, operation: string, hash: Hex) {
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 })
  log({ suite, operation, transaction: hash, status: receipt.status })
  if (receipt.status !== "success") throw new Error(`${operation} reverted: ${hash}`)
  return hash
}

/** Other sandbox roles also sign as the deployer, so its one send here yields on a nonce race. */
const NONCE_RACE = /nonce too low|replacement transaction underpriced|already known/i
async function withNonceRetry<T>(fn: () => Promise<T>, attempts = 5, backoffMs = 1000) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn()
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      if (attempt >= attempts || !NONCE_RACE.test(text)) throw error
      await new Promise((r) => setTimeout(r, backoffMs))
    }
  }
}

async function fundTreasury() {
  const ownerClient = createWalletClient({ account: owner, chain: foundry, transport: http(l1Url) })
  const hash = await withNonceRetry(() =>
    ownerClient.writeContract({
      address: token,
      abi,
      functionName: "mint",
      args: [treasury.address, TREASURY_POOL],
    }),
  )
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 })
  if (receipt.status !== "success") throw new Error(`Treasury mint reverted: ${hash}`)
  log({
    event: "treasury",
    address: treasury.address,
    pool: TREASURY_POOL.toString(),
    transaction: hash,
  })
}

async function activate(suite: string) {
  const entry = findSuite(suite)
  if (entry?.phase !== "ordinary") throw new Error("Suite is not eligible for the shared stack")
  lifecycle.activate(suite, entry.jump === true)
  const context = {
    privateKey: generatePrivateKey(),
    recipient: privateKeyToAccount(generatePrivateKey()).address,
  }
  contexts.set(suite, context)
  const sender = privateKeyToAccount(context.privateKey).address
  await treasuryQueue.run(() =>
    treasuryClient
      .sendTransaction({ to: sender, value: 100n * 10n ** 18n })
      .then((hash) => confirmed(suite, "gas", hash)),
  )
  log({ suite, phase: entry.phase, sender, recipient: context.recipient, event: "activate" })
  return context
}

async function fund(suite: string, operation: string, body: Record<string, unknown>) {
  chain.assertActive(suite)
  const context = contexts.get(suite)!
  const amount = BigInt(String(body.amount))
  if (amount <= 0n || amount > 100_000n * 10n ** 18n) throw new Error("Invalid fixture amount")
  const account = privateKeyToAccount(context.privateKey)
  const client = createWalletClient({ account, chain: foundry, transport: http(l1Url) })
  // Only the treasury's nonce is shared across suites; everything after this signs as the suite.
  await treasuryQueue.run(() =>
    treasuryClient
      .writeContract({
        address: token,
        abi,
        functionName: "transfer",
        args: [account.address, amount],
      })
      .then((hash) => confirmed(suite, "fund", hash)),
  )
  if (operation === "sipa") {
    const to = String(body.to)
    if (!/^0x[a-fA-F0-9]{40}$/.test(to)) throw new Error("Invalid SIPA address")
    const transaction = await confirmed(
      suite,
      "sipa",
      await client.writeContract({
        address: token,
        abi,
        functionName: "transfer",
        args: [to as Address, amount],
      }),
    )
    return { transaction }
  }
  const recipient = AztecAddress.fromStringUnsafe(String(body.to))
  return depositThroughPortal({
    l1RpcUrl: l1Url,
    node,
    token,
    portal,
    depositorKey: context.privateKey,
    recipient,
    amount,
    advance: async () => {
      await chain.progress(suite, await node.getBlockNumber(), 1)
    },
    log: (entry) => log({ suite, ...entry }),
  })
}

// Initialize once, before any consumer. Subsequent progress may only move the clock forward.
await debug("warpL2TimeAtLeastTo", [Math.floor(Date.now() / 1000)])
await fundTreasury()
await health()
let closing = false
const server = createServer(async (request, response) => {
  response.setHeader("content-type", "application/json")
  try {
    if (closing || request.method !== "POST" || request.headers["x-e2e-run"] !== runKey)
      throw new Error("Wrong or stopped E2E run")
    let raw = ""
    for await (const chunk of request) {
      raw += chunk
      if (raw.length > 4096) throw new Error("Request too large")
    }
    const body = JSON.parse(raw)
    const { suite, id } = body
    if (typeof suite !== "string" || typeof id !== "string" || !/^[a-zA-Z0-9-]{1,100}$/.test(id))
      throw new Error("Invalid suite/request identity")
    const operation = request.url?.slice(1)
    const result = await once.run(`${suite}:${id}`, { operation, body }, async () => {
      if (operation === "health") return health()
      if (operation === "activate" || operation === "deactivate") {
        if (request.headers["x-e2e-control"] !== controlKey)
          throw new Error("Only the runner controls suite lifetimes")
        if (operation === "activate") return activate(suite)
        await lifecycle.deactivate(suite)
        contexts.delete(suite)
        log({ suite, event: "deactivate" })
        return { ok: true }
      }
      chain.assertActive(suite)
      if (operation === "progress") {
        return lifecycle.run(suite, async () => {
          // Sampled here rather than by the caller, so concurrent lanes share one target and the
          // mining that meets it instead of each spending its own blocks of a finite chain-time
          // budget. Callers that already know the height they are waiting past pass `after`.
          const after = body.after ?? (await chain.block())
          log({ suite, operation, request: id, after, count: body.count })
          return chain.progress(suite, after, body.count)
        })
      }
      log({ suite, operation, request: id })
      if (operation === "warp") return lifecycle.run(suite, () => chain.jump(suite, body.seconds))
      if (operation === "sipa" || operation === "deposit")
        return lifecycle.run(suite, () => fund(suite, operation, body))
      throw new Error("Unknown fixture operation")
    })
    response.end(JSON.stringify(result))
  } catch (error) {
    response.statusCode = 400
    response.end(JSON.stringify({ error: String(error) }))
  }
})
server.requestTimeout = 250_000
server.listen(Number(process.env.E2E_COORDINATOR_PORT ?? 5099), "127.0.0.1", () =>
  console.log("Shared E2E fixture coordinator ready"),
)
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    closing = true
    server.close()
    server.closeAllConnections()
  })
