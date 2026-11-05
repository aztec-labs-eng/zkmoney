/**
 * Turns the sandbox vault's knobs on the running sandbox: make a yield holding's exit illiquid and release it,
 * fill the vault, or raise its share price.
 *
 * Usage: pnpm --filter @obsidion/sandbox-env sandbox:vault [--vault <tag>] <command>
 *   --vault <tag>        a mock vault of holdings.json (default: the first)
 *   status               liquidity, cap, assets and share price
 *   liquidity <DAI|max>  what can leave now; a redeem past it reverts with NotEnoughLiquidity()
 *   cap <DAI|max>        the most the vault holds; at or below its assets, maxDeposit is 0
 *   yield <DAI>          mints DAI to the vault, which raises the share price
 */
import { readFileSync } from "fs"
import { parseArgs } from "util"
import { holdingFeatureId, holdingFeatures, pinnedOxideDeployment } from "@obsidion/core/oxide"
import {
  createPublicClient,
  createWalletClient,
  formatUnits,
  http,
  maxUint256,
  parseAbi,
  parseUnits,
} from "viem"
import type { Abi, Address, Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { mockVaultArtifact, readSandboxHoldings } from "./lib/sandboxHoldings.js"
import { sandboxPortal } from "./sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"

const L1_RPC_URL = process.env.L1_RPC_URL || "http://localhost:8545"
/** The deployer, which owns the vault and the DAI mint. */
const OWNER_KEY = (process.env.L1_PRIVATE_KEY ||
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80") as Hex
const USAGE =
  "usage: sandbox:vault [--vault <tag>] status | liquidity <DAI|max> | cap <DAI|max> | yield <DAI>"

const mintAbi = parseAbi(["function mint(address to, uint256 amount)"])

const amountOf = (arg: string | undefined, decimals: number): bigint => {
  if (arg === "max") return maxUint256
  if (!arg || !/^\d+(\.\d+)?$/.test(arg)) throw new Error(USAGE)
  return parseUnits(arg, decimals)
}

const shown = (value: bigint, decimals: number): string =>
  value === maxUint256 ? "max" : formatUnits(value, decimals)

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    options: { vault: { type: "string" } },
    allowPositionals: true,
  })
  const [command, arg] = positionals
  const mocks = readSandboxHoldings().filter((h) => h.kind === "yield" && "mock" in h.share)
  const vault = values.vault ? mocks.find(({ tag }) => tag === values.vault) : mocks[0]
  if (!vault) throw new Error(`holdings.json lists no mock vault ${values.vault ?? ""}`)
  const manifest: unknown = JSON.parse(readFileSync(SANDBOX_MANIFEST_PATH, "utf8"))
  const { deployment } = pinnedOxideDeployment(manifest, { portal: sandboxPortal() })
  const id = holdingFeatureId("yield", vault.tag, deployment.label)
  const holding = holdingFeatures(deployment).holdings.find((h) => h.id === id)
  if (!holding) throw new Error(`the sandbox manifest has no yield holding ${id}`)
  const address = holding.held.underlying as Address
  const dai = holding.base.underlying as Address

  const account = privateKeyToAccount(OWNER_KEY)
  const publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
  const walletClient = createWalletClient({ account, chain: foundry, transport: http(L1_RPC_URL) })
  const { abi } = mockVaultArtifact()
  const read = (functionName: string, args: readonly unknown[] = []) =>
    publicClient.readContract({ address, abi, functionName, args }) as Promise<bigint>
  const write = async (to: Address, toAbi: Abi, functionName: string, args: readonly unknown[]) =>
    publicClient.waitForTransactionReceipt({
      hash: await walletClient.writeContract({ address: to, abi: toAbi, functionName, args }),
    })
  const decimals = Number(await read("decimals"))

  switch (command) {
    case "liquidity":
      await write(address, abi, "setLiquidity", [amountOf(arg, decimals)])
      break
    case "cap":
      await write(address, abi, "setDepositCap", [amountOf(arg, decimals)])
      break
    case "yield":
      await write(dai, mintAbi, "mint", [address, amountOf(arg, decimals)])
      break
    case "status":
    case undefined:
      break
    default:
      throw new Error(USAGE)
  }

  const [liquidity, cap, assets, maxDeposit, price] = await Promise.all([
    read("liquidity"),
    read("depositCap"),
    read("totalAssets"),
    read("maxDeposit", [address]),
    read("convertToAssets", [10n ** BigInt(decimals)]),
  ])
  console.log(`${holding.id} vault ${address} (portal ${holding.held.portal})`)
  console.log(`  liquidity   ${shown(liquidity, decimals)} DAI`)
  console.log(
    `  cap         ${shown(cap, decimals)} DAI (maxDeposit ${shown(maxDeposit, decimals)})`,
  )
  console.log(`  assets      ${shown(assets, decimals)} DAI`)
  console.log(`  share price ${formatUnits(price, decimals)} DAI`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
