#!/usr/bin/env node
// Forces an L1 reorg on the local-network anvil. Mirrors the pinned @aztec/ethereum
// EthCheatCodes.reorg(): pause interval-mining + automine, anvil_rollback(depth), restore.
// Zero deps on purpose — @aztec/* is not hoisted to the root node_modules.
//
// Usage: node scripts/reorg-l1.mjs <depth> [rpcUrl=http://localhost:8545]

const depth = Number(process.argv[2])
const rpcUrl = process.argv[3] ?? "http://localhost:8545"
if (!Number.isInteger(depth) || depth < 1) {
  console.error("usage: node scripts/reorg-l1.mjs <depth> [rpcUrl]")
  process.exit(1)
}

let id = 0
async function rpc(method, params = []) {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
  })
  const json = await res.json()
  if (json.error) throw new Error(`${method}: ${JSON.stringify(json.error)}`)
  return json.result
}

const tip = Number(await rpc("eth_blockNumber"))
if (depth >= tip) {
  console.error(`refusing: depth ${depth} >= current L1 tip ${tip}`)
  process.exit(1)
}

const [interval, automine] = await Promise.all([
  rpc("anvil_getIntervalMining"),
  rpc("anvil_getAutomine"),
])
try {
  if (interval) await rpc("anvil_setIntervalMining", [0])
  if (automine) await rpc("anvil_setAutomine", [false])
  await rpc("anvil_rollback", [depth])
} finally {
  if (automine) await rpc("anvil_setAutomine", [true])
  if (interval) await rpc("anvil_setIntervalMining", [interval])
}

const newTip = Number(await rpc("eth_blockNumber"))
console.log(`L1 reorg done: tip ${tip} -> ${newTip} (depth ${depth})`)
