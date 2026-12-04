/**
 * The sandbox's vault holdings, from `holdings.json`. A vault is a MockVault the deploy makes over
 * Main's token (`mock`, its share symbol), or one already on L1 (`address`), which the deploy skips
 * where it has no code, as a mainnet vault on a plain sandbox. Each gets a bridge of its shares.
 */
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import { erc4626Abi, isAddress, type Abi, type Address, type Hex } from "viem"
import { VAULT_CONVERSIONS, type VaultConversion } from "./holdingFeatures.js"
import { SANDBOX_HOLDINGS_PATH } from "../sandboxPaths.js"

const ARTIFACT = fileURLToPath(
  new URL("../../contracts/out/MockVault.sol/MockVault.json", import.meta.url),
)
const BUILD = fileURLToPath(new URL("../build-contracts.sh", import.meta.url))
const TAG = /^[a-z0-9]+(-[a-z0-9]+)*$/

export interface SandboxVault {
  /** The vault's bridge row key, and its feature's tag. */
  tag: string
  name: string
  conversion: VaultConversion
  vault: { mock: string } | { address: Address }
}

/** A vault the deploy placed: its share token and the Portal it deployed for it. */
export interface DeployedVault {
  tag: string
  conversion: VaultConversion
  token: Address
  portal: Address
  l2Token: string
  deployedAtBlock: string
}

/** The compiled MockVault; `build` compiles it first, a no-op when it is current. */
export function mockVaultArtifact({ build = false } = {}): { abi: Abi; bytecode: Hex } {
  if (build) execFileSync(BUILD, { stdio: "inherit" })
  const { abi, bytecode } = JSON.parse(readFileSync(ARTIFACT, "utf8"))
  return { abi, bytecode: bytecode.object }
}

export const readSandboxVaults = (path = SANDBOX_HOLDINGS_PATH): SandboxVault[] =>
  parseSandboxVaults(JSON.parse(readFileSync(path, "utf8")), path)

export function parseSandboxVaults(list: unknown, where: string): SandboxVault[] {
  if (!Array.isArray(list)) throw new Error(`${where}: expected a list of vaults`)
  const vaults = list.map((entry, i) => sandboxVault(entry, `${where}[${i}]`))
  if (new Set(vaults.map(({ tag }) => tag)).size !== vaults.length) {
    throw new Error(`${where} lists a tag twice`)
  }
  return vaults
}

function sandboxVault(entry: unknown, where: string): SandboxVault {
  const { tag, name, conversion, vault, ...rest } = (entry ?? {}) as Record<string, unknown>
  const fail = (what: string): never => {
    throw new Error(`${where}: ${what}`)
  }
  if (Object.keys(rest).length) fail(`unknown fields ${Object.keys(rest).join(", ")}`)
  if (typeof tag !== "string" || !TAG.test(tag)) fail(`tag ${String(tag)} is not kebab-case`)
  if (typeof name !== "string" || !name) fail("name is missing")
  if (!VAULT_CONVERSIONS.includes(conversion as VaultConversion)) {
    fail(`conversion ${String(conversion)} is none of ${VAULT_CONVERSIONS.join(", ")}`)
  }
  const kinds = Object.entries((vault ?? {}) as Record<string, unknown>)
  const [kind, value] = kinds[0] ?? []
  const valid =
    kinds.length === 1 &&
    typeof value === "string" &&
    ((kind === "mock" && value) || (kind === "address" && isAddress(value)))
  if (!valid) fail("vault must be one of { mock: <symbol> }, { address }")
  if (kind === "mock" && conversion !== "None")
    fail("a mock vault holds Main's token: conversion None")
  return entry as SandboxVault
}

/**
 * Each vault, with a Portal of its shares from `deployPortal`. A vault already on L1 with conversion
 * `None` must hold Main's token; the sdk checks a converting vault's asset when it binds the route.
 */
export async function deployVaults(params: {
  client: ExtendedViemWalletClient
  /** Turns the mock vaults' knobs. */
  owner: Address
  /** Main's token. */
  asset: Address
  vaults: readonly SandboxVault[]
  deployPortal: (underlying: Address) => Promise<{ portal: Address; l2Token: string }>
}): Promise<DeployedVault[]> {
  const { client } = params
  const deployed: DeployedVault[] = []
  for (const vault of params.vaults) {
    let token: Address
    if ("mock" in vault.vault) {
      const { abi, bytecode } = mockVaultArtifact({ build: true })
      const mock = await deployL1Contract(client, abi, bytecode, [
        params.asset,
        vault.name,
        vault.vault.mock,
        params.owner,
      ])
      token = mock.address.toString() as Address
    } else {
      token = vault.vault.address
      const code = await client.getCode({ address: token })
      if (!code || code === "0x") {
        console.log(`Skipping vault ${vault.tag}: ${token} has no code on this L1`)
        continue
      }
      const asset = await client.readContract({
        address: token,
        abi: erc4626Abi,
        functionName: "asset",
      })
      if (vault.conversion === "None" && asset.toLowerCase() !== params.asset.toLowerCase()) {
        throw new Error(`vault ${vault.tag} holds ${asset}, not Main's token ${params.asset}`)
      }
    }
    console.log(`Deploying the portal of vault ${vault.tag}...`)
    const deployedAtBlock = String(await client.getBlockNumber())
    const { portal, l2Token } = await params.deployPortal(token)
    deployed.push({
      tag: vault.tag,
      conversion: vault.conversion,
      token,
      portal,
      l2Token,
      deployedAtBlock,
    })
  }
  return deployed
}
