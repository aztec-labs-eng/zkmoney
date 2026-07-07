#!/usr/bin/env node
// Operator tool: configure + fund the staging SubsidyManager so oxide's relayer
// (withdrawals mode, `run.sh --modes deposits,withdrawals`) can finalize zero-tip
// L2->L1 withdrawals. With both tips zero the processor's whole reward IS the
// subsidy, so a configured + funded SubsidyManager is what lets the profit gate
// clear; the recipient stays whole (subsidy is separate from the withdrawal amount).
//
// Reads pure L1 state via viem/eth_call — depends on neither the mirrored l1-bridge
// ABI nor the vendored yarn realm (avoids the dual-@aztec-realm build). All owner-key
// writes are gated behind --execute and are NOT run by default.
//
// Default (read-only) prints owner(), TOKEN(), decimals, the current
// $processorConfig(withdrawSelector), and the SubsidyManager reserve balance — no tx.
//
//   node configure-withdrawal-subsidy.mjs            # dry read-only report
//   node configure-withdrawal-subsidy.mjs --execute  # owner-key writes (see README)
//
// See scripts/README-withdrawals.md for wei sizing (the identity-oracle footgun),
// funding, and owner-key handling.

import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import {
  createPublicClient,
  createWalletClient,
  formatUnits,
  getAbiItem,
  getAddress,
  http,
  isAddress,
  toFunctionSelector,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { sepolia } from "viem/chains"

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const RELAYER_DIR = join(SCRIPT_DIR, "..")

// Reuse the relayer's gitignored .env so the broad-authority owner key can live in a
// file instead of the command line / shell history. Values already in the environment
// win, matching run.sh's loader precedence.
function loadDotEnv(path) {
  if (!existsSync(path)) return
  for (const raw of readFileSync(path, "utf8").split("\n")) {
    const line = raw.trim()
    if (!line || line.startsWith("#") || !line.includes("=")) continue
    const eq = line.indexOf("=")
    const key = line.slice(0, eq).trim()
    let val = line.slice(eq + 1).trim()
    val = val.replace(/^["']|["']$/g, "")
    if (!key || process.env[key] !== undefined) continue
    process.env[key] = val
  }
}
loadDotEnv(join(RELAYER_DIR, ".env"))

const MANIFEST_URL = process.env.ENV_REGISTRY_URL ?? "https://d1g9k2awa2mp7i.cloudfront.net/staging.json"
const RPC_URL = process.env.SEPOLIA_RPC_URL ?? process.env.L1_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com"
const OWNER_KEY_ENV = "SUBSIDY_OWNER_PRIVATE_KEY"
const EXPECTED_CHAIN_ID = 11155111 // Sepolia

// Cross-check guard for the withdraw selector derived below. This is the value oxide's
// relayer keys the reward on (vendored WITHDRAW_OPERATION_SELECTOR); if the derivation
// ever drifts (viem serialization change, fragment typo), keying the WRONG selector
// would silently leave the profit gate unfunded. So we assert against the known-good byte4.
const EXPECTED_WITHDRAW_SELECTOR = "0x35e066cc"

// Wei-scale floor for `base` (the identity-oracle footgun). The v1 relayer prices token
// 1:1 against wei, so `base` must exceed gas·gasPrice·safety — realistically >= ~1e14 wei
// (see README). A whole-token-looking value (1 USDC = 1e6 base-units for 6-dp USDC) never
// clears the gate. 1e12 sits far above any plausible whole-token mistake and an order of
// magnitude below the cheapest correct base, so it rejects the footgun without false alarms.
const MIN_SANE_BASE_WEI = 10n ** 12n

// --- minimal inline ABI fragments (no vendored realm, no l1-bridge import) ---

// Full withdraw shape, ONLY used to derive the selector. The outer `_args` tuple parens
// are load-bearing: the canonical signature is
// withdraw(((address,uint256,uint256,uint256,uint256),uint256,uint256,bytes32[],uint256,bytes32,bytes)).
const WITHDRAW_FRAGMENT = {
  type: "function",
  name: "withdraw",
  stateMutability: "nonpayable",
  outputs: [],
  inputs: [
    {
      name: "_args",
      type: "tuple",
      components: [
        {
          name: "content",
          type: "tuple",
          components: [
            { name: "recipient", type: "address" },
            { name: "amount", type: "uint256" },
            { name: "processorTip", type: "uint256" },
            { name: "proverTip", type: "uint256" },
            { name: "randomness", type: "uint256" },
          ],
        },
        { name: "epochNumber", type: "uint256" },
        { name: "leafIndex", type: "uint256" },
        { name: "path", type: "bytes32[]" },
        { name: "checkpointNumber", type: "uint256" },
        { name: "withdrawalId", type: "bytes32" },
        { name: "teeSignature", type: "bytes" },
      ],
    },
  ],
}

const SUBSIDY_MANAGER_ABI = [
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "TOKEN", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "PORTAL", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "POOL", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  {
    type: "function",
    name: "$processorConfig",
    stateMutability: "view",
    inputs: [{ name: "selector", type: "bytes4" }],
    outputs: [
      { name: "base", type: "uint256" },
      { name: "matchBps", type: "uint256" },
      { name: "max", type: "uint256" },
    ],
  },
  {
    type: "function",
    name: "setProcessorConfig",
    stateMutability: "nonpayable",
    inputs: [
      { name: "selector", type: "bytes4" },
      { name: "base", type: "uint256" },
      { name: "matchBps", type: "uint256" },
      { name: "max", type: "uint256" },
    ],
    outputs: [],
  },
]

const ERC20_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "mint",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
]

function deriveWithdrawSelector() {
  const selector = toFunctionSelector(getAbiItem({ abi: [WITHDRAW_FRAGMENT], name: "withdraw" }))
  if (selector.toLowerCase() !== EXPECTED_WITHDRAW_SELECTOR) {
    throw new Error(
      `withdraw selector drift: derived ${selector}, expected ${EXPECTED_WITHDRAW_SELECTOR} ` +
        "(vendored WITHDRAW_OPERATION_SELECTOR). Refusing to key the wrong reward selector.",
    )
  }
  return selector
}

async function fetchManifest() {
  const res = await fetch(MANIFEST_URL)
  if (!res.ok) throw new Error(`manifest fetch failed: ${res.status} ${MANIFEST_URL}`)
  const m = await res.json()
  const cur = m?.versions?.v4?.current
  if (!cur) throw new Error("no versions.v4.current in manifest")
  for (const k of ["subsidyManager", "portal", "pool"]) {
    if (!cur[k] || !isAddress(cur[k])) throw new Error(`manifest v4.current.${k} missing/invalid: ${cur[k]}`)
  }
  return {
    subsidyManager: getAddress(cur.subsidyManager),
    portal: getAddress(cur.portal),
    pool: getAddress(cur.pool),
    l2Token: cur.l2Token,
    rollupVersion: cur.rollupVersion,
  }
}

// Env-only wei value; explicit (no default) so an operator must state it in full base-units.
function requireWei(name) {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === "") throw new Error(`${name} is required (wei-scale base-units)`)
  let v
  try {
    v = BigInt(raw.trim())
  } catch {
    throw new Error(`${name} must be an integer in wei (got ${JSON.stringify(raw)})`)
  }
  if (v < 0n) throw new Error(`${name} must be non-negative`)
  return v
}

function fmt(value, decimals) {
  return decimals === undefined ? `${value}` : `${value} (${formatUnits(value, decimals)} tokens)`
}

async function main() {
  const execute = process.argv.includes("--execute")
  const withdrawSelector = deriveWithdrawSelector()
  const manifest = await fetchManifest()

  const publicClient = createPublicClient({ chain: sepolia, transport: http(RPC_URL) })
  const chainId = await publicClient.getChainId()
  if (chainId !== EXPECTED_CHAIN_ID) {
    throw new Error(`RPC chainId ${chainId} != expected Sepolia ${EXPECTED_CHAIN_ID} (RPC ${RPC_URL})`)
  }

  const sm = manifest.subsidyManager
  const read = (functionName, args = []) =>
    publicClient.readContract({ address: sm, abi: SUBSIDY_MANAGER_ABI, functionName, args })

  const owner = getAddress(await read("owner"))
  const token = getAddress(await read("TOKEN"))
  const smPortal = getAddress(await read("PORTAL"))
  const smPool = getAddress(await read("POOL"))

  let decimals
  let symbol = "?"
  try {
    decimals = Number(await publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: "decimals" }))
    symbol = await publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: "symbol" })
  } catch {
    // Some tokens omit decimals()/symbol(); the report still works without them.
  }

  const [curBase, curMatchBps, curMax] = await read("$processorConfig", [withdrawSelector])
  const reserve = await publicClient.readContract({
    address: token,
    abi: ERC20_ABI,
    functionName: "balanceOf",
    args: [sm],
  })

  console.log("== withdrawal SubsidyManager: read-only report ==")
  console.log(`manifest        : ${MANIFEST_URL}`)
  console.log(`rpc             : ${RPC_URL} (chainId ${chainId})`)
  console.log(`subsidyManager  : ${sm}`)
  console.log(`  owner()       : ${owner}`)
  console.log(`  PORTAL()      : ${smPortal}`)
  console.log(`  POOL()        : ${smPool}`)
  console.log(`  TOKEN()       : ${token} (${symbol}${decimals === undefined ? "" : `, ${decimals} decimals`})`)
  console.log(`manifest portal : ${manifest.portal}`)
  console.log(`manifest pool   : ${manifest.pool}`)
  console.log(`withdrawSelector: ${withdrawSelector}`)
  console.log("current $processorConfig(withdrawSelector):")
  console.log(`  base          : ${fmt(curBase, decimals)}`)
  console.log(`  matchBps      : ${curMatchBps}`)
  console.log(`  max           : ${fmt(curMax, decimals)}`)
  console.log(`reserve balance : ${fmt(reserve, decimals)}`)

  // Bound the SubsidyManager to THIS deployment's portal/pool before trusting it.
  if (smPortal !== manifest.portal) {
    throw new Error(`SubsidyManager.PORTAL() ${smPortal} != manifest portal ${manifest.portal}`)
  }
  if (smPool !== manifest.pool) {
    throw new Error(`SubsidyManager.POOL() ${smPool} != manifest pool ${manifest.pool}`)
  }

  if (!execute) {
    console.log("\n(dry read-only — pass --execute with owner-key + SUBSIDY_BASE_WEI/SUBSIDY_MAX_WEI to write)")
    return
  }

  // --- write path (owner-key, gated) ---
  const ownerKey = process.env[OWNER_KEY_ENV]
  if (!ownerKey) throw new Error(`${OWNER_KEY_ENV} unset — the owner key must come from env, never a CLI arg`)
  const account = privateKeyToAccount(ownerKey.startsWith("0x") ? ownerKey : `0x${ownerKey}`)
  if (getAddress(account.address) !== owner) {
    throw new Error(`${OWNER_KEY_ENV} address ${account.address} != SubsidyManager.owner() ${owner} — aborting before any write`)
  }

  const base = requireWei("SUBSIDY_BASE_WEI")
  const max = requireWei("SUBSIDY_MAX_WEI")
  if (base < MIN_SANE_BASE_WEI) {
    throw new Error(
      `SUBSIDY_BASE_WEI ${base} is below the wei-scale floor ${MIN_SANE_BASE_WEI}. ` +
        "The relayer prices token 1:1 against wei, so `base` must exceed gas·gasPrice·safety " +
        `(~1e14 wei). ${base}${decimals === undefined ? "" : ` = ${formatUnits(base, decimals)} whole tokens`} ` +
        "looks like a whole-token amount — that NEVER clears the profit gate. See README-withdrawals.md.",
    )
  }
  if (max < base) throw new Error(`SUBSIDY_MAX_WEI ${max} < SUBSIDY_BASE_WEI ${base} (need max >= base)`)

  const walletClient = createWalletClient({ account, chain: sepolia, transport: http(RPC_URL) })

  console.log(`\n== setProcessorConfig(${withdrawSelector}, base=${base}, matchBps=0, max=${max}) ==`)
  const cfgHash = await walletClient.writeContract({
    address: sm,
    abi: SUBSIDY_MANAGER_ABI,
    functionName: "setProcessorConfig",
    args: [withdrawSelector, base, 0n, max],
  })
  console.log(`  tx: ${cfgHash}`)
  const cfgReceipt = await publicClient.waitForTransactionReceipt({ hash: cfgHash })
  if (cfgReceipt.status !== "success") throw new Error(`setProcessorConfig reverted (${cfgHash})`)

  // Fund the reserve (optional). `Pool.processWithdrawals*` is permissionless, so size
  // this against base × concurrency PLUS third-party-processor headroom (see README).
  const reserveRaw = process.env.SUBSIDY_RESERVE_WEI
  if (reserveRaw !== undefined && reserveRaw.trim() !== "") {
    const fundAmount = requireWei("SUBSIDY_RESERVE_WEI")
    if (fundAmount < base) console.warn(`WARN: SUBSIDY_RESERVE_WEI ${fundAmount} < base ${base} — funds < one payout`)
    const method = (process.env.SUBSIDY_FUND_METHOD ?? "mint").toLowerCase()
    if (method !== "mint" && method !== "transfer") {
      throw new Error(`SUBSIDY_FUND_METHOD must be 'mint' or 'transfer' (got ${method})`)
    }
    console.log(`\n== fund reserve via ${method}(${sm}, ${fundAmount}) ==`)
    const fundHash = await walletClient.writeContract({
      address: token,
      abi: ERC20_ABI,
      functionName: method,
      args: [sm, fundAmount],
    })
    console.log(`  tx: ${fundHash}`)
    const fundReceipt = await publicClient.waitForTransactionReceipt({ hash: fundHash })
    if (fundReceipt.status !== "success") throw new Error(`${method} reverted (${fundHash})`)
  }

  // Read back to verify.
  const [newBase, newMatchBps, newMax] = await read("$processorConfig", [withdrawSelector])
  const newReserve = await publicClient.readContract({
    address: token,
    abi: ERC20_ABI,
    functionName: "balanceOf",
    args: [sm],
  })
  console.log("\n== verified ==")
  console.log(`  base=${newBase} matchBps=${newMatchBps} max=${newMax}`)
  console.log(`  reserve balance: ${fmt(newReserve, decimals)}`)
}

main().catch((err) => {
  console.error("ERROR:", err.message ?? err)
  process.exit(1)
})
