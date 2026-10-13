/**
 * Reads and moves the AI call demo vaults on the sandbox. `apy` sets a vault's market rate, and `accrue` adds a lump
 * of interest at once, both as the market owner. `shares` reads an address's shares in each vault and their DAI value.
 *
 *   pnpm ai-call:vault status
 *   pnpm ai-call:vault apy <vault> <percent>      for example: apy prime 6.5
 *   pnpm ai-call:vault accrue <vault> <DAI>       for example: accrue hy 25
 *   pnpm ai-call:vault shares <address>
 *
 * `<vault>` is a vault id, symbol or name, or a part of one, such as `prime` or `hy`.
 */
import { resolve } from "node:path"
import { AiCallCuratorVaultAbi } from "@oxide/l1-contracts/abis/AiCallCuratorVault.js"
import { AiCallLendingMarketAbi } from "@oxide/l1-contracts/abis/AiCallLendingMarket.js"
import {
  createPublicClient,
  createWalletClient,
  formatUnits,
  getAddress,
  http,
  isAddress,
  parseUnits,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { DEFAULT_OWNER_KEY, type AiCallDemo, type AiCallDemoVault } from "./deploySandboxAiCall.js"
import { DEFAULT_L1_RPC_URL } from "./deploySandboxOxide.js"
import { readSandboxManifest, sandboxPortal } from "./sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"

const USAGE =
  "usage: pnpm ai-call:vault status | apy <vault> <percent> | accrue <vault> <DAI> | shares <address>"

function pickVault(vaults: AiCallDemoVault[], query: string | undefined): AiCallDemoVault {
  const q = (query ?? "").toLowerCase()
  const matches = vaults.filter((v) =>
    [v.id, v.symbol, v.name].some((field) => field.toLowerCase().includes(q)),
  )
  if (!q || matches.length !== 1) {
    throw new Error(`name one vault: ${vaults.map((v) => `${v.id} (${v.symbol})`).join(", ")}`)
  }
  return matches[0]
}

async function main(): Promise<void> {
  const [mode, arg1, arg2] = process.argv.slice(2)
  const l1RpcUrl = process.env.L1_RPC_URL || DEFAULT_L1_RPC_URL
  const manifest = readSandboxManifest(
    resolve(process.env.OXIDE_SANDBOX_MANIFEST_PATH || SANDBOX_MANIFEST_PATH),
  )
  const portal = sandboxPortal().toLowerCase()
  const demo = manifest.deployments.find((d) => d.portal.toLowerCase() === portal)?.aiCallDemo as
    | AiCallDemo
    | undefined
  const vaults = demo?.vaults ?? []
  if (vaults.length === 0) {
    throw new Error("the sandbox has no AI call demo vaults; run pnpm oxide:sandbox:deploy-ai-call")
  }
  const publicClient = createPublicClient({ chain: foundry, transport: http(l1RpcUrl) })
  const owner = () =>
    createWalletClient({
      account: privateKeyToAccount((process.env.L1_PRIVATE_KEY || DEFAULT_OWNER_KEY) as Hex),
      chain: foundry,
      transport: http(l1RpcUrl),
    })
  const send = async (hash: Hex, what: string) => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success") throw new Error(`${what} reverted (${hash})`)
  }
  const read = <T>(address: `0x${string}`, functionName: string, args: unknown[] = []) =>
    publicClient.readContract({
      address,
      abi: AiCallCuratorVaultAbi,
      functionName,
      args,
    } as never) as Promise<T>
  const dai = (value: bigint) => `${formatUnits(value, 18)} DAI`
  const status = async (v: AiCallDemoVault) => {
    const [apyBps, totalAssets, totalSupply] = await Promise.all([
      read<bigint>(v.vault, "apyBps"),
      read<bigint>(v.vault, "totalAssets"),
      read<bigint>(v.vault, "totalSupply"),
    ])
    const price = await read<bigint>(v.vault, "convertToAssets", [10n ** 18n])
    console.log(
      `${v.name} (${v.symbol}) ${v.vault}: APY ${Number(apyBps) / 100}%, ` +
        `holds ${dai(totalAssets)} for ${formatUnits(totalSupply, 18)} shares, 1 share = ${dai(
          price,
        )}`,
    )
  }

  if (mode === "status") {
    for (const v of vaults) await status(v)
  } else if (mode === "apy") {
    const v = pickVault(vaults, arg1)
    const percent = Number(arg2)
    if (!Number.isFinite(percent) || percent < 0) throw new Error(USAGE)
    await send(
      await owner().writeContract({
        address: v.market,
        abi: AiCallLendingMarketAbi,
        functionName: "setApy",
        args: [BigInt(Math.round(percent * 100))],
      }),
      "setApy",
    )
    await status(v)
  } else if (mode === "accrue") {
    const v = pickVault(vaults, arg1)
    if (!arg2) throw new Error(USAGE)
    await send(
      await owner().writeContract({
        address: v.market,
        abi: AiCallLendingMarketAbi,
        functionName: "addInterest",
        args: [parseUnits(arg2, 18)],
      }),
      "addInterest",
    )
    await status(v)
  } else if (mode === "shares") {
    if (!arg1 || !isAddress(arg1)) throw new Error(USAGE)
    const holder = getAddress(arg1)
    for (const v of vaults) {
      const shares = await read<bigint>(v.vault, "balanceOf", [holder])
      const value = await read<bigint>(v.vault, "convertToAssets", [shares])
      console.log(`${v.name}: ${formatUnits(shares, 18)} ${v.symbol}, worth ${dai(value)}`)
    }
  } else {
    throw new Error(USAGE)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
