import { existsSync, readFileSync } from "fs"
import { resolve } from "path"
import { parseArgs } from "util"
import { Network, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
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
  type PublicClient,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { resolveSipaAddress, sendEmptyTxs } from "@obsidion/sdk"
import { createAztecDeploymentWallet } from "./deploySandboxOxide.js"

const DEFAULT_VERSION = "v4"
const DEFAULT_L1_RPC_URL = "http://localhost:8545"
const DEFAULT_AZTEC_NODE_URL = "http://localhost:8080"
const DEFAULT_MANIFEST_URL = "http://localhost:8082/oxide/sandbox.json"
const DEFAULT_MANIFEST_PATH = "address-registry/sandbox.json"
const DEFAULT_MINTER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
const HEX_PRIVATE_KEY = /^0x[0-9a-fA-F]{64}$/
// The sandbox L2 has no continuous sequencer — an L1->L2 message only becomes consumable once
// blocks are produced, and only filler txs produce them here. The resolver's SIPA watcher polls
// every ~12s, so give it (plus the relayer's sweep) a generous window before giving up.
const SWEEP_WAIT_MS = 2 * 60 * 1000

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
  pnpm oxide:sandbox:fund-sipa --tag alice --amount 1000
  pnpm oxide:sandbox:fund-sipa --sipa 0xSipaAddress --amount 1000
  pnpm oxide:sandbox:fund-sipa 0xSipaAddress 1000

Options:
  --tag <label>             Wallet tag to fund, e.g. "alice" for alice.<ensDomain>. Resolved
                            through the registry's CCIP gateway, so the resolver already watches
                            the address and the wallet need not have published one.
  --sipa <address>          SIPA deposit address to fund (may be first positional).
                            Exactly one of --tag / --sipa is required.
  --amount <amount>         Human token amount, using token decimals (default: 1000)
  --manifestUrl <url>       Sandbox manifest URL (default: ${DEFAULT_MANIFEST_URL})
  --manifestPath <path>     Fallback manifest path (default: ${DEFAULT_MANIFEST_PATH})
  --version <version>       Manifest versions.* key (default: v4; use v5 for the :8182 canonical band)
  --l1RpcUrl <url>          Local L1 RPC URL (default: ${DEFAULT_L1_RPC_URL})
  --aztecNodeUrl <url>      Local Aztec node URL, used to advance L2 blocks after the sweep
                            (default: ${DEFAULT_AZTEC_NODE_URL})
  --privateKey <key>        Token-owner key (default: Anvil account #0; or L1_PRIVATE_KEY)
  --allowBelowFee           Allow funding at/below the SIPA deposit fee floor
  --skipBlockAdvance        Skip waiting for the relayer's sweep and advancing L2 blocks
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

/**
 * Sender-side CCIP resolve of `<tag>.<ensDomain>` to a deposit address. The resolver derives the
 * address itself, so — unlike one the wallet derives locally — it is already watched and needs no
 * `broadcast_sipa` from the recipient before the relayer will sweep it.
 */
async function resolveTag(
  publicClient: PublicClient,
  tuple: OxideEnvTuple,
  tag: string,
): Promise<Address> {
  if (!tuple.registry) {
    throw new Error("sandbox manifest is missing shared.accountRegistry")
  }
  if (!tuple.ensDomain) {
    throw new Error("sandbox manifest is missing shared.ensDomain")
  }
  const name = `${tag}.${tuple.ensDomain}`
  try {
    // The sdk builds against the @aztec/viem fork; same duck type, incompatible nominal types.
    return await resolveSipaAddress(publicClient as never, tuple.registry as Address, name)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes("AccountRegistry__UserNotFound")) {
      throw new Error(`no wallet is registered as "${name}" — onboard it first, or pass --sipa`)
    }
    throw error
  }
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2)
  const { values, positionals } = parseArgs({
    args: rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs,
    allowPositionals: true,
    options: {
      tag: { type: "string" },
      sipa: { type: "string" },
      amount: { type: "string" },
      manifestUrl: { type: "string" },
      manifestPath: { type: "string" },
      version: { type: "string" },
      l1RpcUrl: { type: "string" },
      aztecNodeUrl: { type: "string" },
      privateKey: { type: "string" },
      allowBelowFee: { type: "boolean", default: false },
      skipBlockAdvance: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  })

  if (values.help) {
    printHelp()
    return
  }

  // With --tag there is no address positional, so the leading positional is the amount.
  const tag = values.tag?.trim()
  const sipa = values.sipa ?? (tag ? undefined : positionals[0])
  if (tag && values.sipa) {
    throw new Error("pass either --tag or --sipa, not both")
  }
  if (!tag && (!sipa || !isAddress(sipa))) {
    throw new Error("--tag, or a --sipa deposit address that is a valid L1 address, is required")
  }

  const amountText = values.amount ?? (tag ? positionals[0] : positionals[1]) ?? "1000"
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
  const sipaAddress = tag ? await resolveTag(publicClient, tuple, tag) : (sipa as Address)
  const depositFeeStore = tuple.depositFeeStore as Address
  const decimals = tokenDecimalsForNetwork(Network.SANDBOX)
  const [symbol, fee, beforeBalance] = await Promise.all([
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
  if (tag) console.log(`  tag:        ${tag}.${tuple.ensDomain}`)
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

  if (values.skipBlockAdvance) return

  // The sandbox L2 produces a block only when a tx lands in one — nothing drives it on a timer. The
  // relayer's sweep sends an L1->L2 message that needs blocks to become consumable, so without this
  // the deposit can sit "discovered but not credited" indefinitely. Poll the SIPA's L1 balance for
  // the sweep, driving L2 blocks throughout, then advance a few more so the resulting message ripens.
  console.log("")
  console.log("Waiting for the sweep and advancing L2 blocks (sandbox has no continuous sequencer)...")
  const aztecNodeUrl = values.aztecNodeUrl ?? env("AZTEC_NODE_URL", DEFAULT_AZTEC_NODE_URL)
  const { wallet, from: driver, paymentMethod } = await createAztecDeploymentWallet(aztecNodeUrl)
  try {
    const deadline = Date.now() + SWEEP_WAIT_MS
    let swept = false
    while (Date.now() < deadline) {
      await sendEmptyTxs(wallet, driver, 2, paymentMethod)
      const remaining = await publicClient.readContract({
        address: token,
        abi: tokenAbi,
        functionName: "balanceOf",
        args: [sipaAddress],
      })
      if (remaining === 0n) {
        swept = true
        break
      }
    }
    if (swept) {
      console.log("Swept by the relayer — advancing further blocks so the L2 credit becomes consumable...")
      await sendEmptyTxs(wallet, driver, 2, paymentMethod)
      console.log("Done.")
    } else {
      console.log(
        `Timed out after ${SWEEP_WAIT_MS / 1000}s waiting for the relayer to sweep the SIPA; ` +
          "check that resolver-service and oxide-relayer are running.",
      )
    }
  } finally {
    await wallet.stop()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
