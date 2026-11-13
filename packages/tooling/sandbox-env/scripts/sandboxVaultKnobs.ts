/**
 * Turns a sandbox mock vault's or spot asset's knobs on the running sandbox.
 *
 * Usage: pnpm --filter @obsidion/sandbox-env sandbox:vault [--vault <tag>] <command>
 *        pnpm --filter @obsidion/sandbox-env sandbox:vault feed [--tag <tag>] [--usd <n>]
 *   status               liquidity, assets, share price and whether it is paused
 *   liquidity <n|max>    what can leave now; a withdrawal past it reverts with NotEnoughLiquidity()
 *   cap <n|max>          the most assets it holds; a deposit past it reverts with AllCapsReached()
 *   yield <n>            mints Main's token to the vault, which raises the share price
 *   fees <in> <out>      deposit and redeem fees, in basis points, paid to the owner
 *   pause | unpause      a paused vault takes and pays out nothing
 *   feed                 a spot asset's dollar price; `--usd` sets it
 */
import { readFileSync } from "node:fs"
import { parseArgs } from "node:util"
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
import { MockV3AggregatorAbi } from "@oxide/l1-contracts/abis/MockV3Aggregator.js"
import { investId, vaultBridges, vaultFeatureKey } from "./lib/holdingFeatures.js"
import {
  FEED_DECIMALS,
  isSpotRow,
  isVaultRow,
  mockVaultArtifact,
  readSandboxHoldings,
} from "./lib/sandboxHoldings.js"
import { sandboxPortal } from "./sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH, investPathOf } from "./sandboxPaths.js"

const L1_RPC_URL = process.env.L1_RPC_URL || "http://localhost:8545"
/** The deployer, which owns the mock vaults and Main's token. */
const OWNER_KEY = (process.env.L1_PRIVATE_KEY ||
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80") as Hex
const USAGE =
  "usage: sandbox:vault [--vault <tag>] status | liquidity <n|max> | cap <n|max> | yield <n> | fees <in> <out> | pause | unpause\n" +
  "       sandbox:vault feed [--tag <tag>] [--usd <n>]"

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

/** Reads, and with `usd` sets, the mock feed of the spot asset tagged `tag`, or of the first. */
async function feed(tag: string | undefined, usd: string | undefined): Promise<void> {
  const spots = readSandboxHoldings().filter(isSpotRow)
  const spot = tag ? spots.find((row) => row.tag === tag) : spots[0]
  if (!spot) throw new Error(`holdings.json lists no spot asset ${tag ?? ""}`)
  const placed = JSON.parse(readFileSync(investPathOf(SANDBOX_MANIFEST_PATH), "utf8")) as {
    label: string
    invest: { id: string; price: { feed?: string } }[]
  }
  const id = investId(spot.tag, placed.label)
  const address = placed.invest.find((entry) => entry.id === id)?.price.feed as Address | undefined
  if (!address) throw new Error(`the sandbox deployment has no spot asset ${id}`)

  const account = privateKeyToAccount(OWNER_KEY)
  const publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
  const walletClient = createWalletClient({ account, chain: foundry, transport: http(L1_RPC_URL) })
  if (usd !== undefined) {
    const answer = amountOf(usd, FEED_DECIMALS)
    if (answer === 0n) throw new Error(USAGE)
    const hash = await walletClient.writeContract({
      address,
      abi: MockV3AggregatorAbi,
      functionName: "setAnswer",
      args: [answer],
    })
    await publicClient.waitForTransactionReceipt({ hash })
  }
  const [, answer] = await publicClient.readContract({
    address,
    abi: MockV3AggregatorAbi,
    functionName: "latestRoundData",
  })
  console.log(`${id} feed ${address}`)
  console.log(`  price  $${formatUnits(answer, FEED_DECIMALS)}`)
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    options: { vault: { type: "string" }, tag: { type: "string" }, usd: { type: "string" } },
    allowPositionals: true,
  })
  const [command = "status", arg, second] = positionals
  if (command === "feed") return feed(values.tag, values.usd)
  const mocks = readSandboxHoldings()
    .filter(isVaultRow)
    .filter(({ vault }) => "mock" in vault)
  const vault = values.vault ? mocks.find(({ tag }) => tag === values.vault) : mocks[0]
  if (!vault) throw new Error(`holdings.json lists no mock vault ${values.vault ?? ""}`)
  const manifest: unknown = JSON.parse(readFileSync(SANDBOX_MANIFEST_PATH, "utf8"))
  const bridges = vaultBridges(manifest, vault.tag, sandboxPortal())
  if (!bridges) throw new Error(`the sandbox manifest has no vault ${vaultFeatureKey(vault.tag)}`)
  const { id, base, held } = bridges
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
    case "cap":
      await write(address, abi, "setDepositCap", [amountOf(arg, decimals, true)])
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

  const [liquidity, cap, assets, price, depositFee, redeemFee, paused] = await Promise.all([
    read<bigint>("liquidity"),
    read<bigint>("depositCap"),
    read<bigint>("totalAssets"),
    read<bigint>("convertToAssets", [10n ** BigInt(decimals)]),
    read<bigint>("depositFeeBps"),
    read<bigint>("redeemFeeBps"),
    read<boolean>("paused"),
  ])
  console.log(`${id} vault ${address} (portal ${held.portal})`)
  console.log(`  liquidity   ${shown(liquidity, decimals)}`)
  console.log(`  cap         ${shown(cap, decimals)}`)
  console.log(`  assets      ${shown(assets, decimals)}`)
  console.log(`  share price ${formatUnits(price, decimals)}`)
  console.log(`  fees        deposit ${depositFee} bps, redeem ${redeemFee} bps`)
  console.log(`  paused      ${paused}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
