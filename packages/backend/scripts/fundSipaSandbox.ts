import { existsSync, readFileSync } from "fs"
import { resolve } from "path"
import { parseArgs } from "util"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import {
  createPublicClient,
  createWalletClient,
  formatUnits,
  http,
  isAddress,
  parseAbi,
  parseUnits,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"

const DEFAULT_VERSION = "v4"
const DEFAULT_L1_RPC_URL = "http://localhost:8555"
const DEFAULT_MANIFEST_URL = "http://localhost:8082/oxide/sandbox.json"
const DEFAULT_MANIFEST_PATH = "address-registry/sandbox.json"
const DEFAULT_MINTER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
const HEX_PRIVATE_KEY = /^0x[0-9a-fA-F]{64}$/

const tokenAbi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function balanceOf(address owner) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
])

const depositFeeStoreAbi = parseAbi([
  "function depositFee(address token) view returns (uint256)",
])

function env(name: string, fallback = ""): string {
  return process.env[name] || fallback
}

function printHelp(): void {
  console.log(`Usage:
  pnpm oxide:sandbox:fund-sipa --sipa 0xSipaAddress --amount 1000
  pnpm oxide:sandbox:fund-sipa 0xSipaAddress 1000

Options:
  --sipa <address>          SIPA deposit address to fund (required; may be first positional)
  --amount <amount>         Human token amount, using token decimals (default: 1000)
  --manifestUrl <url>       Sandbox manifest URL (default: ${DEFAULT_MANIFEST_URL})
  --manifestPath <path>     Fallback manifest path (default: ${DEFAULT_MANIFEST_PATH})
  --version <version>       Manifest version key (default: ${DEFAULT_VERSION})
  --l1RpcUrl <url>          Local L1 RPC URL (default: ${DEFAULT_L1_RPC_URL})
  --privateKey <key>        Token-owner key (default: Anvil account #0; or L1_PRIVATE_KEY)
  --allowBelowFee           Allow funding at/below the SIPA deposit fee floor
  -h, --help                Show this help
`)
}

function requirePrivateKey(value: string): Hex {
  if (!HEX_PRIVATE_KEY.test(value)) {
    throw new Error("private key must be a 0x-prefixed 32-byte hex string")
  }
  return value as Hex
}

async function loadManifest(params: { manifestUrl: string; manifestPath: string }): Promise<unknown> {
  try {
    const response = await fetch(params.manifestUrl)
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }
    return await response.json()
  } catch (error) {
    const path = resolve(params.manifestPath)
    if (!existsSync(path)) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(
        `failed to fetch ${params.manifestUrl} (${message}) and fallback manifest does not exist at ${path}`,
      )
    }
    return JSON.parse(readFileSync(path, "utf8"))
  }
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2)
  const { values, positionals } = parseArgs({
    args: rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs,
    allowPositionals: true,
    options: {
      sipa: { type: "string" },
      amount: { type: "string" },
      manifestUrl: { type: "string" },
      manifestPath: { type: "string" },
      version: { type: "string" },
      l1RpcUrl: { type: "string" },
      privateKey: { type: "string" },
      allowBelowFee: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  })

  if (values.help) {
    printHelp()
    return
  }

  const sipa = values.sipa ?? positionals[0]
  if (!sipa || !isAddress(sipa)) {
    throw new Error("SIPA deposit address is required and must be a valid L1 address")
  }

  const amountText = values.amount ?? positionals[1] ?? "1000"
  const version = values.version ?? env("OXIDE_VERSION", DEFAULT_VERSION)
  const manifestUrl = values.manifestUrl ?? env("OXIDE_SANDBOX_MANIFEST_URL", DEFAULT_MANIFEST_URL)
  const manifestPath = values.manifestPath ?? env("OXIDE_SANDBOX_MANIFEST_PATH", DEFAULT_MANIFEST_PATH)
  const l1RpcUrl = values.l1RpcUrl ?? env("L1_RPC_URL", DEFAULT_L1_RPC_URL)
  const privateKey = requirePrivateKey(values.privateKey ?? env("L1_PRIVATE_KEY", DEFAULT_MINTER_KEY))

  const manifest = await loadManifest({ manifestUrl, manifestPath })
  const { tuple } = extractOxideEnvTuple(manifest, version)
  if (!tuple.depositFeeStore) {
    throw new Error("sandbox manifest is missing shared.depositFeeStore")
  }

  const account = privateKeyToAccount(privateKey)
  const publicClient = createPublicClient({ chain: foundry, transport: http(l1RpcUrl) })
  const walletClient = createWalletClient({ account, chain: foundry, transport: http(l1RpcUrl) })
  const chainId = await publicClient.getChainId()
  if (chainId !== 31337) {
    throw new Error(`expected local sandbox chainId 31337 at ${l1RpcUrl}, got ${chainId}`)
  }

  const token = tuple.token as Address
  const sipaAddress = sipa as Address
  const depositFeeStore = tuple.depositFeeStore as Address
  const [decimals, symbol, fee, beforeBalance] = await Promise.all([
    publicClient.readContract({ address: token, abi: tokenAbi, functionName: "decimals" }),
    publicClient.readContract({ address: token, abi: tokenAbi, functionName: "symbol" }),
    publicClient.readContract({
      address: depositFeeStore,
      abi: depositFeeStoreAbi,
      functionName: "depositFee",
      args: [token],
    }),
    publicClient.readContract({
      address: token,
      abi: tokenAbi,
      functionName: "balanceOf",
      args: [sipaAddress],
    }),
  ])
  const amount = parseUnits(amountText, decimals)
  if (!values.allowBelowFee && amount <= fee) {
    throw new Error(
      `amount ${formatUnits(amount, decimals)} ${symbol} is at/below deposit fee ` +
        `${formatUnits(fee, decimals)} ${symbol}; choose a larger amount or pass --allowBelowFee`,
    )
  }

  console.log("Funding SIPA from local sandbox token")
  console.log(`  token:      ${token}`)
  console.log(`  sipa:       ${sipaAddress}`)
  console.log(`  minter:     ${account.address}`)
  console.log(`  amount:     ${formatUnits(amount, decimals)} ${symbol}`)
  console.log(`  fee floor:  ${formatUnits(fee, decimals)} ${symbol}`)
  console.log(`  balance:    ${formatUnits(beforeBalance, decimals)} ${symbol}`)

  const mintHash = await walletClient.writeContract({
    address: token,
    abi: tokenAbi,
    functionName: "mint",
    args: [account.address, amount],
    account,
    chain: foundry,
  })
  await publicClient.waitForTransactionReceipt({ hash: mintHash })

  const transferHash = await walletClient.writeContract({
    address: token,
    abi: tokenAbi,
    functionName: "transfer",
    args: [sipaAddress, amount],
    account,
    chain: foundry,
  })
  await publicClient.waitForTransactionReceipt({ hash: transferHash })

  const afterBalance = await publicClient.readContract({
    address: token,
    abi: tokenAbi,
    functionName: "balanceOf",
    args: [sipaAddress],
  })

  console.log("Done")
  console.log(`  mint tx:    ${mintHash}`)
  console.log(`  transfer:   ${transferHash}`)
  console.log(`  balance:    ${formatUnits(afterBalance, decimals)} ${symbol}`)
  console.log("If resolver-service/oxide-relayer are running, they should now discover and sweep it.")
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
