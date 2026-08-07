/**
 * Flip a user's oxide Registry record to the v5 generation on the local sandbox (plan U2).
 *
 * After a v4→v5 migration, the shared L1 Registry still names the user's v4 L2 address + rollup
 * version, so a v5-band SIPA deposit resolves to the stale generation and the sweep fails closed.
 * The production self-heal is a sponsored `updateUserL2Address` UserOp signed by the account's
 * passkey (r1) key — device infra not yet wired. For the sandbox e2e this script performs the same
 * on-chain record flip directly, by impersonating the user's oxideAccount (which `updateUserL2Address`
 * gates to `msg.sender`) via Anvil.
 *
 * Sandbox-only: it refuses any chain other than 31337.
 *
 * Usage:
 *   pnpm oxide:sandbox:flip-registry --account 0xOxideAccount --l2Address 0x<32-byte v5 L2 address>
 *   pnpm oxide:sandbox:flip-registry --account 0xOxideAccount --l2Address 0x... --rollupVersion 3984303557
 */
import { existsSync, readFileSync } from "fs"
import { resolve } from "path"
import { parseArgs } from "util"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
  isAddress,
  parseAbi,
  parseEther,
  type Address,
  type Hex,
} from "viem"
import { foundry } from "viem/chains"

const DEFAULT_VERSION = "v5"
const DEFAULT_L1_RPC_URL = "http://localhost:8545"
// The v5 (offset) band serves the canonical record the migrated account should name.
const DEFAULT_MANIFEST_URL = "http://localhost:8182/oxide/sandbox.json"
const DEFAULT_MANIFEST_PATH = "address-registry/sandbox.json"
const L2_ADDRESS = /^0x[0-9a-fA-F]{64}$/
const ZERO_BYTES32 = `0x${"0".repeat(64)}` as Hex

const registryAbi = parseAbi([
  "struct K1Point { uint256 x; uint256 y; }",
  "struct User { bytes32 nameHash; bytes32 l2Address; uint256 rollupVersion; K1Point stealthPublicKey; address resolver; }",
  "function getUser(address userAddress) view returns (User)",
  "function updateUserL2Address(bytes32 l2Address, uint256 rollupVersion)",
])

function env(name: string, fallback = ""): string {
  return process.env[name] || fallback
}

function printHelp(): void {
  console.log(`Usage:
  pnpm oxide:sandbox:flip-registry --account <oxideAccount> --l2Address <0x 32-byte>

Options:
  --account <address>       The user's L1 oxideAccount (its Registry record is flipped; required)
  --l2Address <bytes32>     The new (v5) L2 address to record (required)
  --rollupVersion <n>       Override the recorded rollup version (default: the manifest's)
  --manifestUrl <url>       Canonical band manifest (default: ${DEFAULT_MANIFEST_URL})
  --manifestPath <path>     Fallback manifest path (default: ${DEFAULT_MANIFEST_PATH})
  --version <version>       Manifest version key (default: ${DEFAULT_VERSION})
  --l1RpcUrl <url>          Local L1 RPC URL (default: ${DEFAULT_L1_RPC_URL})
  -h, --help                Show this help
`)
}

async function loadManifest(manifestUrl: string, manifestPath: string): Promise<unknown> {
  try {
    const res = await fetch(manifestUrl)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } catch (error) {
    const path = resolve(manifestPath)
    if (!existsSync(path)) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`failed to fetch ${manifestUrl} (${message}) and no fallback manifest at ${path}`)
    }
    return JSON.parse(readFileSync(path, "utf8"))
  }
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2)
  const { values } = parseArgs({
    args: rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs,
    allowPositionals: true,
    options: {
      account: { type: "string" },
      l2Address: { type: "string" },
      rollupVersion: { type: "string" },
      manifestUrl: { type: "string" },
      manifestPath: { type: "string" },
      version: { type: "string" },
      l1RpcUrl: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  })

  if (values.help) return printHelp()

  const account = values.account
  if (!account || !isAddress(account)) {
    throw new Error("--account is required and must be a valid L1 address (the user's oxideAccount)")
  }
  const l2Address = values.l2Address
  if (!l2Address || !L2_ADDRESS.test(l2Address)) {
    throw new Error("--l2Address is required and must be a 0x-prefixed 32-byte hex (the v5 L2 address)")
  }

  const version = values.version ?? env("OXIDE_VERSION", DEFAULT_VERSION)
  const manifestUrl = values.manifestUrl ?? env("OXIDE_SANDBOX_MANIFEST_URL", DEFAULT_MANIFEST_URL)
  const manifestPath = values.manifestPath ?? env("OXIDE_SANDBOX_MANIFEST_PATH", DEFAULT_MANIFEST_PATH)
  const l1RpcUrl = values.l1RpcUrl ?? env("L1_RPC_URL", DEFAULT_L1_RPC_URL)

  const manifest = await loadManifest(manifestUrl, manifestPath)
  const { tuple } = extractOxideEnvTuple(manifest, version)
  if (!tuple.registry) throw new Error("manifest is missing shared.accountRegistry")
  const registry = tuple.registry as Address
  const rollupVersion = BigInt(values.rollupVersion ?? tuple.rollupVersion)

  const publicClient = createPublicClient({ chain: foundry, transport: http(l1RpcUrl) })
  const chainId = await publicClient.getChainId()
  if (chainId !== 31337) {
    throw new Error(`refusing to run: expected local sandbox chainId 31337 at ${l1RpcUrl}, got ${chainId}`)
  }

  // Fail loudly BEFORE impersonating if the account never signed up in this registry — otherwise the
  // update reverts with Registry__UserNotFound and the impersonation cleanup is skipped.
  const before = await publicClient.readContract({
    address: registry,
    abi: registryAbi,
    functionName: "getUser",
    args: [account as Address],
  })
  if ((before.nameHash as Hex) === ZERO_BYTES32) {
    throw new Error(
      `oxideAccount ${account} has no record in registry ${registry} — it never signed up in this ` +
        `band (a shared registry across v4/v5 is required; run the U1 partial-adopt deploy first)`,
    )
  }
  console.log(
    `Before: l2Address=${before.l2Address} rollupVersion=${before.rollupVersion} (nameHash=${before.nameHash})`,
  )

  const testClient = createTestClient({ chain: foundry, mode: "anvil", transport: http(l1RpcUrl) })
  const walletClient = createWalletClient({ chain: foundry, transport: http(l1RpcUrl) })
  await testClient.impersonateAccount({ address: account as Address })
  await testClient.setBalance({ address: account as Address, value: parseEther("1") })
  try {
    const hash = await walletClient.writeContract({
      account: account as Address,
      address: registry,
      abi: registryAbi,
      functionName: "updateUserL2Address",
      args: [l2Address as Hex, rollupVersion],
    })
    await publicClient.waitForTransactionReceipt({ hash })
    console.log(`updateUserL2Address sent (tx ${hash})`)
  } finally {
    await testClient.stopImpersonatingAccount({ address: account as Address })
  }

  const after = await publicClient.readContract({
    address: registry,
    abi: registryAbi,
    functionName: "getUser",
    args: [account as Address],
  })
  console.log(`After:  l2Address=${after.l2Address} rollupVersion=${after.rollupVersion}`)
  if ((after.l2Address as Hex).toLowerCase() !== l2Address.toLowerCase() || after.rollupVersion !== rollupVersion) {
    throw new Error("registry record did not update to the requested l2Address/rollupVersion")
  }
  console.log(`✅ Registry record for ${account} flipped to the v5 generation.`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
