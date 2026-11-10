/**
 * Turns a sandbox mock vault's knobs on the running sandbox.
 *
 * Usage: pnpm --filter @obsidion/sandbox-env sandbox:vault [--vault <tag>] <command>
 *   status               liquidity, assets, share price and whether it is paused
 *   liquidity <n|max>    what can leave now; a withdrawal past it reverts with NotEnoughLiquidity()
 *   yield <n>            mints Main's token to the vault, which raises the share price
 *   fees <in> <out>      deposit and redeem fees, in basis points, paid to the owner
 *   pause | unpause      a paused vault takes and pays out nothing
 */
import { readFileSync } from "node:fs"
import { parseArgs } from "node:util"
import { VAULT_ROLES, featureBridge, pinnedOxideDeployment } from "@obsidion/core/oxide"
import {
  createPublicClient,
  createWalletClient,
  formatUnits,
  http,
  maxUint256,
  parseAbi,
  parseUnits,
  type Abi,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { vaultFeatureKey } from "./lib/holdingFeatures.js"
import { mockVaultArtifact, readSandboxVaults } from "./lib/sandboxHoldings.js"
import { sandboxPortal } from "./sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"

const L1_RPC_URL = process.env.L1_RPC_URL || "http://localhost:8545"
/** The deployer, which owns the mock vaults and Main's token. */
const OWNER_KEY = (process.env.L1_PRIVATE_KEY ||
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80") as Hex
const USAGE =
  "usage: sandbox:vault [--vault <tag>] status | liquidity <n|max> | yield <n> | fees <in> <out> | pause | unpause"

const mintAbi = parseAbi(["function mint(address to, uint256 amount)"])

const amountOf = (arg: string | undefined, decimals: number, max = false): bigint => {
  if (max && arg === "max") return maxUint256
  if (!arg || !/^\d+(\.\d+)?$/.test(arg)) throw new Error(USAGE)
  return parseUnits(arg, decimals)
}

const bpsOf = (arg: string | undefined): bigint => {
  if (!arg || !/^\d+$/.test(arg) || BigInt(arg) > 10_000n) throw new Error(USAGE)
  return BigInt(arg)
}

const shown = (value: bigint, decimals: number): string =>
  value === maxUint256 ? "max" : formatUnits(value, decimals)

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    options: { vault: { type: "string" } },
    allowPositionals: true,
  })
  const [command = "status", arg, second] = positionals
  const mocks = readSandboxVaults().filter(({ vault }) => "mock" in vault)
  const vault = values.vault ? mocks.find(({ tag }) => tag === values.vault) : mocks[0]
  if (!vault) throw new Error(`holdings.json lists no mock vault ${values.vault ?? ""}`)
  const manifest: unknown = JSON.parse(readFileSync(SANDBOX_MANIFEST_PATH, "utf8"))
  const { deployment } = pinnedOxideDeployment(manifest, { portal: sandboxPortal() })
  const id = `fea-${vaultFeatureKey(vault.tag)}-${deployment.label}`
  const feature = deployment.features?.find((f) => f.id === id)
  const held = feature && featureBridge(deployment, feature, VAULT_ROLES.held)
  const base = feature && featureBridge(deployment, feature, VAULT_ROLES.base)
  if (!held || !base) throw new Error(`the sandbox manifest has no vault ${id}`)
  const address = held.underlying as Address

  const account = privateKeyToAccount(OWNER_KEY)
  const publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
  const walletClient = createWalletClient({ account, chain: foundry, transport: http(L1_RPC_URL) })
  const { abi } = mockVaultArtifact()
  const read = <T>(functionName: string, args: readonly unknown[] = []) =>
    publicClient.readContract({ address, abi, functionName, args }) as Promise<T>
  const write = async (to: Address, toAbi: Abi, functionName: string, args: readonly unknown[]) =>
    publicClient.waitForTransactionReceipt({
      hash: await walletClient.writeContract({ address: to, abi: toAbi, functionName, args }),
    })
  const decimals = Number(await read<number>("decimals"))

  switch (command) {
    case "liquidity":
      await write(address, abi, "setLiquidity", [amountOf(arg, decimals, true)])
      break
    case "yield":
      await write(base.underlying as Address, mintAbi, "mint", [address, amountOf(arg, decimals)])
      break
    case "fees":
      await write(address, abi, "setFees", [bpsOf(arg), bpsOf(second)])
      break
    case "pause":
    case "unpause":
      await write(address, abi, command, [])
      break
    case "status":
      break
    default:
      throw new Error(USAGE)
  }

  const [liquidity, assets, price, depositFee, redeemFee, paused] = await Promise.all([
    read<bigint>("liquidity"),
    read<bigint>("totalAssets"),
    read<bigint>("convertToAssets", [10n ** BigInt(decimals)]),
    read<bigint>("depositFeeBps"),
    read<bigint>("redeemFeeBps"),
    read<boolean>("paused"),
  ])
  console.log(`${id} vault ${address} (portal ${held.portal})`)
  console.log(`  liquidity   ${shown(liquidity, decimals)}`)
  console.log(`  assets      ${shown(assets, decimals)}`)
  console.log(`  share price ${formatUnits(price, decimals)}`)
  console.log(`  fees        deposit ${depositFee} bps, redeem ${redeemFee} bps`)
  console.log(`  paused      ${paused}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
