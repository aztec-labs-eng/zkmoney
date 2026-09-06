/**
 * Flip a user's oxide user record to the v5 generation on the local sandbox.
 *
 * After a v4→v5 migration, the shared L1 AccountMetadataRegistry still names the user's v4 L2
 * address + rollup version, so a v5-band SIPA deposit resolves to the stale generation and the
 * sweep fails closed. The production self-heal is a sponsored `updateL2Address` UserOp signed by
 * the account's passkey (r1) key — device infra not yet wired. For the sandbox e2e this script
 * performs the same on-chain record flip directly, by impersonating the user's oxideAccount (which
 * `updateL2Address` gates to the user or the registration controller) via Anvil.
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
const DEFAULT_MANIFEST_PATH = "config-service/generated/oxide/sandbox.json"
const L2_ADDRESS = /^0x[0-9a-fA-F]{64}$/

const metadataRegistryAbi = parseAbi([
  "struct K1Point { uint256 x; uint256 y; }",
  "struct UserRecord { bytes32 l2Address; uint256 rollupVersion; K1Point publicKey; address resolverOperator; }",
  "function getUserRecord(address user) view returns (UserRecord)",
  "function hasUserRecord(address user) view returns (bool)",
  "function updateL2Address(address user, bytes32 l2Address, uint256 rollupVersion)",
])

const nameRegistryAbi = parseAbi(["function accountMetadataRegistry() view returns (address)"])

function env(name: string, fallback = ""): string {
  return process.env[name] || fallback
}

function printHelp(): void {
  console.log(`Usage:
  pnpm oxide:sandbox:flip-registry --account <oxideAccount> --l2Address <0x 32-byte>

Options:
  --account <address>       The user's L1 oxideAccount (its user record is flipped; required)
  --l2Address <bytes32>     The new (v5) L2 address to record (required)
  --rollupVersion <n>       Override the recorded rollup version (default: the manifest's)
  --manifestPath <path>     Canonical band manifest file (default: ${DEFAULT_MANIFEST_PATH},
                            this tree's own — each band's tree carries its own manifest)
  --version <version>       Manifest version key (default: ${DEFAULT_VERSION})
  --l1RpcUrl <url>          Local L1 RPC URL (default: ${DEFAULT_L1_RPC_URL})
  -h, --help                Show this help
`)
}

function loadManifest(manifestPath: string): unknown {
  const path = resolve(manifestPath)
  if (!existsSync(path)) {
    throw new Error(
      `sandbox manifest not found at ${path} — run the sandbox oxide deploy first, or pass --manifestPath`,
    )
  }
  return JSON.parse(readFileSync(path, "utf8"))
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
  const manifestPath = values.manifestPath ?? env("OXIDE_SANDBOX_MANIFEST_PATH", DEFAULT_MANIFEST_PATH)
  const l1RpcUrl = values.l1RpcUrl ?? env("L1_RPC_URL", DEFAULT_L1_RPC_URL)

  const manifest = loadManifest(manifestPath)
  const { tuple } = extractOxideEnvTuple(manifest, version)
  if (!tuple.registry) throw new Error("manifest is missing shared.nameRegistry")
  const nameRegistry = tuple.registry as Address
  const rollupVersion = BigInt(values.rollupVersion ?? tuple.rollupVersion)

  const publicClient = createPublicClient({ chain: foundry, transport: http(l1RpcUrl) })
  const chainId = await publicClient.getChainId()
  if (chainId !== 31337) {
    throw new Error(`refusing to run: expected local sandbox chainId 31337 at ${l1RpcUrl}, got ${chainId}`)
  }

  // The name registry names its own metadata registry, so a manifest published before oxide added
  // the key still resolves.
  const registry =
    (tuple.accountMetadataRegistry as Address | undefined) ??
    ((await publicClient.readContract({
      address: nameRegistry,
      abi: nameRegistryAbi,
      functionName: "accountMetadataRegistry",
    })) as Address)

  // Fail loudly BEFORE impersonating if the account never signed up in this registry — getUserRecord
  // reverts for a missing record and the impersonation cleanup would be skipped.
  const present = await publicClient.readContract({
    address: registry,
    abi: metadataRegistryAbi,
    functionName: "hasUserRecord",
    args: [account as Address],
  })
  if (!present) {
    throw new Error(
      `oxideAccount ${account} has no record in registry ${registry} — it never signed up in this ` +
        `band (a shared registry across v4/v5 is required; run the U1 partial-adopt deploy first)`,
    )
  }
  const before = await publicClient.readContract({
    address: registry,
    abi: metadataRegistryAbi,
    functionName: "getUserRecord",
    args: [account as Address],
  })
  console.log(`Before: l2Address=${before.l2Address} rollupVersion=${before.rollupVersion}`)

  const testClient = createTestClient({ chain: foundry, mode: "anvil", transport: http(l1RpcUrl) })
  const walletClient = createWalletClient({ chain: foundry, transport: http(l1RpcUrl) })
  await testClient.impersonateAccount({ address: account as Address })
  await testClient.setBalance({ address: account as Address, value: parseEther("1") })
  try {
    const hash = await walletClient.writeContract({
      account: account as Address,
      address: registry,
      abi: metadataRegistryAbi,
      functionName: "updateL2Address",
      args: [account as Address, l2Address as Hex, rollupVersion],
    })
    await publicClient.waitForTransactionReceipt({ hash })
    console.log(`updateL2Address sent (tx ${hash})`)
  } finally {
    await testClient.stopImpersonatingAccount({ address: account as Address })
  }

  const after = await publicClient.readContract({
    address: registry,
    abi: metadataRegistryAbi,
    functionName: "getUserRecord",
    args: [account as Address],
  })
  console.log(`After:  l2Address=${after.l2Address} rollupVersion=${after.rollupVersion}`)
  if ((after.l2Address as Hex).toLowerCase() !== l2Address.toLowerCase() || after.rollupVersion !== rollupVersion) {
    throw new Error("user record did not update to the requested l2Address/rollupVersion")
  }
  console.log(`✅ User record for ${account} flipped to the v5 generation.`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
