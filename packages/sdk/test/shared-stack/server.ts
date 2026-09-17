import { createServer, get } from "node:http"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { readFileSync, appendFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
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
  CANARY_SUITES,
  ChainCoordinator,
  Once,
  SerialQueue,
  SuiteQueue,
} from "../../../../scripts/e2e/coordinator.js"

const dir = process.env.E2E_RUN_DIR!
const runKey = process.env.E2E_RUN_KEY!
const controlKey = process.env.E2E_CONTROL_KEY!
const mode = process.env.E2E_MODE!
if (!dir || !runKey || !controlKey || !["shared", "canary"].includes(mode))
  throw new Error(
    "Shared E2E coordinator needs E2E_RUN_DIR, E2E_RUN_KEY, E2E_CONTROL_KEY and E2E_MODE (shared|canary)",
  )
const nodeUrl = "http://127.0.0.1:8080"
const l1Url = "http://127.0.0.1:8545"
const node = createAztecNodeClient(nodeUrl)
const publicClient = createPublicClient({ chain: foundry, transport: http(l1Url) })
if ((await publicClient.getChainId()) !== 31337)
  throw new Error("Fixture service requires Anvil chain 31337")
const owner = mnemonicToAccount(ANVIL_TEST_MNEMONIC)
const ownerClient = createWalletClient({ account: owner, chain: foundry, transport: http(l1Url) })
const abi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function approve(address spender, uint256 amount) returns (bool)",
])
const manifest = await (await fetch("http://127.0.0.1:8083/oxide/sandbox.json")).json()
const deployment = manifest.deployments.at(-1)
const token = deployment.token as Address
const portal = deployment.portal as Address
const manifestSuites: { id: string; phase: string }[] = JSON.parse(
  readFileSync(new URL("../../../../scripts/e2e/suites.json", import.meta.url), "utf8"),
)
// Lanes claim ordinary suites in manifest order; expiry suites are run by the expiry step.
const queue = new SuiteQueue(
  manifestSuites
    .filter((s) => s.phase === "ordinary" && (mode === "shared" || CANARY_SUITES.includes(s.id)))
    .map((s) => s.id),
)
const contexts = new Map<string, { privateKey: Hex; recipient: Address }>()
const funding = new SerialQueue()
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

const chain = new ChainCoordinator({
  block: () => node.getBlockNumber(),
  mine: () => debug("mineBlock"),
  warp: (seconds) => debug("warpL2TimeAtLeastBy", [seconds]),
})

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
  await promisify(execFile)("pgrep", ["-f", "oxide-relayer/dest/bin/oxide-relayer.js"])
  const header = (await node.getBlockData("latest"))?.header
  if (!header) throw new Error("Node has no latest block")
  const timestamp = Number(header.globalVariables.timestamp)
  const drift = timestamp - Math.floor(Date.now() / 1000)
  if (drift > 20 * 3600 || drift < -300)
    throw new Error(`Unsafe chain/browser date drift: ${drift}s`)
  return { runKey, block: await node.getBlockNumber(), timestamp, drift }
}

async function confirmed(suite: string, operation: string, hash: Hex) {
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 })
  log({ suite, operation, transaction: hash, status: receipt.status })
  if (receipt.status !== "success") throw new Error(`${operation} reverted: ${hash}`)
  return hash
}

async function activate(suite: string) {
  const entry = manifestSuites.find((entry) => entry.id === suite)
  if (!entry || !["ordinary", "expiry"].includes(entry.phase))
    throw new Error("Suite is not eligible for the shared stack")
  chain.activate(suite, entry.phase)
  const context = {
    privateKey: generatePrivateKey(),
    recipient: privateKeyToAccount(generatePrivateKey()).address,
  }
  contexts.set(suite, context)
  const sender = privateKeyToAccount(context.privateKey).address
  await funding.run(() =>
    ownerClient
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
  await confirmed(
    suite,
    "mint",
    await ownerClient.writeContract({
      address: token,
      abi,
      functionName: "mint",
      args: [account.address, amount],
    }),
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
  await confirmed(
    suite,
    "approve",
    await client.writeContract({
      address: token,
      abi,
      functionName: "approve",
      args: [portal, amount],
    }),
  )
  const secret = Fr.random()
  const commitment = await computeRecipientCommitment(secret, recipient as never)
  const portalContract = new OxidePortalContract(
    createExtendedL1Client([l1Url], context.privateKey, foundry),
    portal,
  )
  const { event } = await portalContract.deposit(
    Fr.fromHexString(commitment.toString() as Hex),
    amount,
    { waitForReceipt: true },
  )
  if (!event) throw new Error("Deposit receipt has no deposit event")
  log({
    suite,
    operation: "deposit",
    leafIndex: event.leafIndex.toString(),
    messageKey: event.messageKey.toString(),
  })
  const deadline = Date.now() + 180_000
  while (!(await isL1ToL2MessageReady(node as never, event.messageKey))) {
    if (Date.now() > deadline) throw new Error("Deposit message did not become consumable")
    await chain.progress(suite, await node.getBlockNumber(), 1)
  }
  return {
    leafIndex: event.leafIndex.toString(),
    amount: amount.toString(),
    recipient: recipient.toString(),
    messageSecret: secret.toString(),
  }
}

// Initialize once, before any consumer. Subsequent progress may only move the clock forward.
await debug("warpL2TimeAtLeastTo", [Math.floor(Date.now() / 1000)])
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
      if (operation === "health") {
        const status = await health()
        // The report step reads this after the coordinator has been cancelled.
        writeFileSync(resolve(dir, "health.json"), JSON.stringify(status))
        return status
      }
      if (operation === "claim") {
        if (request.headers["x-e2e-control"] !== controlKey)
          throw new Error("Only lane runners claim suites")
        const claimed = queue.claim(`${suite}:${id}`)
        log({ lane: suite, suite: claimed, event: "claim" })
        return { suite: claimed }
      }
      if (operation === "activate" || operation === "deactivate") {
        if (request.headers["x-e2e-control"] !== controlKey)
          throw new Error("Only the runner controls suite lifetimes")
        if (operation === "activate") return activate(suite)
        await funding.run(async () => {})
        await chain.settled()
        chain.deactivate(suite)
        contexts.delete(suite)
        log({ suite, event: "deactivate" })
        return { ok: true }
      }
      chain.assertActive(suite)
      log({
        suite,
        operation,
        request: id,
        ...(operation === "progress" ? { after: body.after, count: body.count } : {}),
      })
      if (operation === "progress") return chain.progress(suite, body.after, body.count)
      if (operation === "warp") return chain.warp(suite, body.seconds)
      if (operation === "sipa" || operation === "deposit")
        return funding.run(() => fund(suite, operation, body))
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
