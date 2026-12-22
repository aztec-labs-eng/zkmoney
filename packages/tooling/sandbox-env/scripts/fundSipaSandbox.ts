import { resolve } from "path"
import { parseArgs } from "util"
import { pinnedOxideDeployment, type OxideBridge } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createPublicClient,
  createWalletClient,
  erc4626Abi,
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
import { readDepositFee, resolveSipaAddress, sendEmptyTxs } from "@obsidion/sdk"
import { createAztecDeploymentWallet } from "./deploySandboxOxide.js"
import { isDeploymentWeth, wrapEth } from "./lib/sandboxWeth.js"
import { readSandboxManifest, sandboxPortal, sandboxTuple } from "./sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"

const DEFAULT_L1_RPC_URL = "http://localhost:8545"
const DEFAULT_AZTEC_NODE_URL = "http://localhost:8080"
const DEFAULT_MINTER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
const HEX_PRIVATE_KEY = /^0x[0-9a-fA-F]{64}$/
const SWEEP_WAIT_MS = 2 * 60 * 1000

const tokenAbi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function balanceOf(address owner) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
])
const portalAbi = parseAbi(["function TX_AMOUNT_CAP() view returns (uint256)"])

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
  --asset <symbol|address>  The row whose token to send, by its token's symbol or address, e.g.
                            "sUSDS" (default: the pinned bridge's). sUSDS is minted as USDS and
                            deposited into the vault for the SIPA. WETH is wrapped from the
                            token owner's ETH.
  --manifestPath <path>     Sandbox manifest file (default: ${SANDBOX_MANIFEST_PATH})
  --portal <address>        Deployment to fund (default: OXIDE_PORTAL, else the pin the sandbox
                            oxide deploy wrote to oxide-relayer/.env.sandbox)
  --l1RpcUrl <url>          Local L1 RPC URL (default: ${DEFAULT_L1_RPC_URL})
  --aztecNodeUrl <url>      Local Aztec node URL, used to advance L2 blocks after the sweep
                            (default: ${DEFAULT_AZTEC_NODE_URL})
  --privateKey <key>        Token-owner key (default: Anvil account #0; or L1_PRIVATE_KEY)
  --allowBelowFee           Allow funding at/below the SIPA deposit fee floor
  --allowAboveCap           Allow funding above what one sweep can deposit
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

async function resolveTag(
  publicClient: PublicClient,
  tuple: OxideEnvTuple,
  tag: string,
): Promise<Address> {
  if (!tuple.sipaResolver) {
    throw new Error("sandbox manifest is missing shared.sipaResolver")
  }
  if (!tuple.ensDomain) {
    throw new Error("sandbox manifest is missing shared.ensDomain")
  }
  const name = `${tag}.${tuple.ensDomain}`
  try {
    return await resolveSipaAddress(publicClient as never, tuple.sipaResolver as Address, name)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (
      message.includes("Resolver__UserNotFound") ||
      message.includes("AccountMetadataRegistry__UserRecordNotFound")
    ) {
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
      asset: { type: "string" },
      manifestPath: { type: "string" },
      portal: { type: "string" },
      l1RpcUrl: { type: "string" },
      aztecNodeUrl: { type: "string" },
      privateKey: { type: "string" },
      allowBelowFee: { type: "boolean", default: false },
      allowAboveCap: { type: "boolean", default: false },
      skipBlockAdvance: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  })

  if (values.help) {
    printHelp()
    return
  }

  const tag = values.tag?.trim()
  const sipa = values.sipa ?? (tag ? undefined : positionals[0])
  if (tag && values.sipa) {
    throw new Error("pass either --tag or --sipa, not both")
  }
  if (!tag && (!sipa || !isAddress(sipa))) {
    throw new Error("--tag, or a --sipa deposit address that is a valid L1 address, is required")
  }

  const amountText = values.amount ?? (tag ? positionals[0] : positionals[1]) ?? "1000"
  const portal = values.portal ?? sandboxPortal()
  const manifestPath =
    values.manifestPath ?? env("OXIDE_SANDBOX_MANIFEST_PATH", SANDBOX_MANIFEST_PATH)
  const l1RpcUrl = values.l1RpcUrl ?? env("L1_RPC_URL", DEFAULT_L1_RPC_URL)
  const privateKey = requirePrivateKey(
    values.privateKey ?? env("L1_PRIVATE_KEY", DEFAULT_MINTER_KEY),
  )

  const manifest = readSandboxManifest(manifestPath)
  const tuple = sandboxTuple(manifest, portal)
  if (!tuple.depositSIPAFactory) {
    throw new Error("sandbox manifest is missing depositSIPAFactory")
  }

  const account = privateKeyToAccount(privateKey)
  const publicClient = createPublicClient({ chain: foundry, transport: http(l1RpcUrl) })
  const walletClient = createWalletClient({ account, chain: foundry, transport: http(l1RpcUrl) })
  const chainId = await publicClient.getChainId()
  if (chainId !== 31337) {
    throw new Error(`expected local sandbox chainId 31337 at ${l1RpcUrl}, got ${chainId}`)
  }

  const { deployment } = pinnedOxideDeployment(manifest, { portal })
  const row = await rowBridge(publicClient, manifest, portal, values.asset)
  const token = row.underlying as Address
  const sipaAddress = tag ? await resolveTag(publicClient, tuple, tag) : (sipa as Address)
  const [symbol, decimals, fee, beforeBalance, txAmountCap] = await Promise.all([
    publicClient.readContract({ address: token, abi: tokenAbi, functionName: "symbol" }),
    publicClient.readContract({ address: token, abi: tokenAbi, functionName: "decimals" }),
    readDepositFee(publicClient as never, {
      forwardingTable: tuple.forwardingTable as Address,
      token,
      rowKey: tuple.depositSIPAFactory as Address,
    }),
    publicClient.readContract({
      address: token,
      abi: tokenAbi,
      functionName: "balanceOf",
      args: [sipaAddress],
    }),
    publicClient.readContract({
      address: row.portal as Address,
      abi: portalAbi,
      functionName: "TX_AMOUNT_CAP",
    }),
  ])
  const amount = parseUnits(amountText, decimals)
  if (!values.allowAboveCap && beforeBalance + amount > txAmountCap + fee) {
    throw new Error(
      `${formatUnits(
        beforeBalance + amount,
        decimals,
      )} ${symbol} in the SIPA is above what one sweep can deposit, ` +
        `${formatUnits(
          txAmountCap + fee,
          decimals,
        )} ${symbol}; choose a smaller amount or pass --allowAboveCap`,
    )
  }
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

  const { mintHash, transferHash } = isDeploymentWeth(deployment, token)
    ? await wrapEth({ l1RpcUrl, senderKey: privateKey, weth: token, amount, to: sipaAddress }).then(
        (sent) => ({ mintHash: sent.wrapHash, transferHash: sent.transferHash }),
      )
    : await send(publicClient, walletClient, token, sipaAddress, amount)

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
  console.log(
    "If resolver-service/oxide-relayer are running, they should now discover and sweep it.",
  )

  if (values.skipBlockAdvance) return

  console.log("")
  console.log(
    "Waiting for the sweep and advancing L2 blocks (sandbox has no continuous sequencer)...",
  )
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
      console.log(
        "Swept by the relayer — advancing further blocks so the L2 credit becomes consumable...",
      )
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

async function rowBridge(
  publicClient: PublicClient,
  manifest: unknown,
  portal: string,
  asset: string | undefined,
): Promise<OxideBridge> {
  const { deployment, pinned } = pinnedOxideDeployment(manifest, { portal })
  if (!asset) return pinned
  const wanted = asset.toLowerCase()
  for (const bridge of deployment.bridges) {
    if (bridge.underlying.toLowerCase() === wanted) return bridge
    const symbol = await publicClient.readContract({
      address: bridge.underlying as Address,
      abi: tokenAbi,
      functionName: "symbol",
    })
    if (symbol.toLowerCase() === wanted) return bridge
  }
  throw new Error(`the pinned sandbox deployment has no row for ${asset}`)
}

async function send(
  publicClient: PublicClient,
  walletClient: ReturnType<typeof createWalletClient>,
  token: Address,
  to: Address,
  amount: bigint,
): Promise<{ mintHash: Hex; transferHash: Hex }> {
  const account = walletClient.account!
  const write = async (request: Parameters<typeof walletClient.writeContract>[0]): Promise<Hex> => {
    const hash = await walletClient.writeContract(request)
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success") throw new Error(`L1 tx ${hash} reverted`)
    return hash
  }
  const usds = await publicClient
    .readContract({ address: token, abi: erc4626Abi, functionName: "asset" })
    .catch(() => undefined)
  if (!usds) {
    const mintHash = await write({
      address: token,
      abi: tokenAbi,
      functionName: "mint",
      args: [account.address, amount],
      account,
      chain: foundry,
    })
    const transferHash = await write({
      address: token,
      abi: tokenAbi,
      functionName: "transfer",
      args: [to, amount],
      account,
      chain: foundry,
    })
    return { mintHash, transferHash }
  }
  const assets = (await publicClient.readContract({
    address: token,
    abi: erc4626Abi,
    functionName: "convertToAssets",
    args: [amount],
  })) as bigint
  const mintHash = await write({
    address: usds as Address,
    abi: tokenAbi,
    functionName: "mint",
    args: [account.address, assets],
    account,
    chain: foundry,
  })
  await write({
    address: usds as Address,
    abi: tokenAbi,
    functionName: "approve",
    args: [token, assets],
    account,
    chain: foundry,
  })
  const transferHash = await write({
    address: token,
    abi: erc4626Abi,
    functionName: "deposit",
    args: [assets, to],
    account,
    chain: foundry,
  })
  return { mintHash, transferHash }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
