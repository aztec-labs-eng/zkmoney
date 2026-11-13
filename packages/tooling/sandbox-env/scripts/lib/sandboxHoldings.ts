/**
 * The sandbox's holdings, from `holdings.json`. A vault is a MockVault the deploy makes over Main's
 * token (`mock`, its share symbol), or one already on L1 (`address`), which the deploy skips where
 * it has no code, as a mainnet vault on a plain sandbox. Each gets a bridge of its shares. A spot
 * row is an investing asset: Sky's USDS, or a mainnet token on a fork.
 */
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import {
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
} from "@oxide/l1-contracts/abis/MockV3Aggregator.js"
import type { SwapHop } from "@obsidion/core/oxide"
import { erc4626Abi, isAddress, parseUnits, type Abi, type Address, type Hex } from "viem"
import {
  SPOT_CONVERSIONS,
  VAULT_CONVERSIONS,
  type SpotConversion,
  type VaultConversion,
} from "./holdingFeatures.js"
import { SANDBOX_HOLDINGS_PATH } from "../sandboxPaths.js"

const ARTIFACT = fileURLToPath(
  new URL("../../contracts/out/MockVault.sol/MockVault.json", import.meta.url),
)
const BUILD = fileURLToPath(new URL("../build-contracts.sh", import.meta.url))
const TAG = /^[a-z0-9]+(-[a-z0-9]+)*$/
/** The decimals of a Chainlink USD feed, which the mock answers in. */
export const FEED_DECIMALS = 8
const USD = new RegExp(`^\\d+(\\.\\d{1,${FEED_DECIMALS}})?$`)

/** The feed's answer for a dollar price, or undefined for one that is malformed or zero. */
export function feedAnswer(usd: string): bigint | undefined {
  const answer = USD.test(usd) ? parseUnits(usd, FEED_DECIMALS) : 0n
  return answer > 0n ? answer : undefined
}

/** A Chainlink-shaped USD feed that answers `answer` at the current block's timestamp. */
export async function deployMockFeed(
  client: ExtendedViemWalletClient,
  answer: bigint,
  decimals = FEED_DECIMALS,
): Promise<EthAddress> {
  const { address } = await deployL1Contract(
    client,
    MockV3AggregatorAbi,
    MockV3AggregatorBytecode,
    [decimals, answer],
  )
  return address
}

export interface SandboxVault {
  /** The vault's bridge row key, and its feature's tag. */
  tag: string
  name: string
  conversion: VaultConversion
  vault: { mock: string } | { address: Address }
}

/** An investing asset: Sky's USDS on a bridge of its own, at the mock feed's dollar price. */
export interface UsdsSpot {
  tag: string
  name: string
  kind: "spot"
  conversion: "DaiUsds"
  token: "usds"
  price: { mock: string }
}

/**
 * A mainnet token on a fork, bought from USDC over `path`, priced by its Chainlink feed as the
 * deploy froze it.
 */
export interface ForkSpot {
  tag: string
  name: string
  kind: "spot"
  conversion: "UniswapV3"
  token: { address: Address }
  price: { feed: Address }
  path: SwapHop[]
}

export type SandboxSpot = UsdsSpot | ForkSpot

export const isForkSpot = (spot: SandboxSpot): spot is ForkSpot => spot.conversion === "UniswapV3"

export type SandboxHolding = SandboxVault | SandboxSpot

export const isSpotRow = (row: SandboxHolding): row is SandboxSpot =>
  "kind" in row && row.kind === "spot"
export const isVaultRow = (row: SandboxHolding): row is SandboxVault => !isSpotRow(row)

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

export const readSandboxHoldings = (path = SANDBOX_HOLDINGS_PATH): SandboxHolding[] =>
  parseSandboxHoldings(JSON.parse(readFileSync(path, "utf8")), path)

export function parseSandboxHoldings(list: unknown, where: string): SandboxHolding[] {
  if (!Array.isArray(list)) throw new Error(`${where}: expected a list of holdings`)
  const rows = list.map((entry, i) => sandboxHolding(entry, `${where}[${i}]`))
  if (new Set(rows.map(({ tag }) => tag)).size !== rows.length) {
    throw new Error(`${where} lists a tag twice`)
  }
  // The factory deploys one portal per token.
  const tokens = rows
    .filter(isSpotRow)
    .map((spot) => (isForkSpot(spot) ? spot.token.address.toLowerCase() : spot.token))
  if (new Set(tokens).size !== tokens.length) {
    throw new Error(`${where} lists two spot assets on one token`)
  }
  return rows
}

const FIELDS = {
  vault: ["tag", "name", "conversion", "vault"],
  spot: ["tag", "name", "kind", "conversion", "token", "price", "path"],
}

function sandboxHolding(entry: unknown, where: string): SandboxHolding {
  const row = (entry ?? {}) as Record<string, unknown>
  const fail = (what: string): never => {
    throw new Error(`${where}: ${what}`)
  }
  const { tag, name, kind } = row
  if (kind !== undefined && kind !== "spot") fail(`kind ${String(kind)} is not spot`)
  const unknown = Object.keys(row).filter((key) => !FIELDS[kind ? "spot" : "vault"].includes(key))
  if (unknown.length) fail(`unknown fields ${unknown.join(", ")}`)
  if (typeof tag !== "string" || !TAG.test(tag)) fail(`tag ${String(tag)} is not kebab-case`)
  if (typeof name !== "string" || !name) fail("name is missing")
  return kind ? sandboxSpot(row, fail) : sandboxVault(row, fail)
}

function sandboxSpot(row: Record<string, unknown>, fail: (what: string) => never): SandboxSpot {
  const { conversion } = row
  if (!SPOT_CONVERSIONS.includes(conversion as SpotConversion)) {
    fail(`conversion ${String(conversion)} is none of ${SPOT_CONVERSIONS.join(", ")}`)
  }
  return conversion === "UniswapV3" ? forkSpot(row, fail) : usdsSpot(row, fail)
}

function usdsSpot(row: Record<string, unknown>, fail: (what: string) => never): UsdsSpot {
  const { token, price, path } = row
  if (token !== "usds") fail('token must be "usds", Sky\'s USDS')
  if (path !== undefined) fail("a DaiUsds asset takes no path")
  const { mock, ...other } = (price ?? {}) as Record<string, unknown>
  if (Object.keys(other).length || typeof mock !== "string" || !feedAnswer(mock)) {
    fail("price must be { mock: <dollars> }, above zero")
  }
  return row as unknown as UsdsSpot
}

/** Uniswap V3's largest fee, in hundredths of a basis point: 100%. */
const MAX_POOL_FEE = 1_000_000

/** One key, holding an address. */
const addressOnly = (value: unknown, key: string): boolean => {
  const entries = Object.entries((value ?? {}) as Record<string, unknown>)
  return entries.length === 1 && entries[0][0] === key && isAddress(String(entries[0][1]))
}

function forkSpot(row: Record<string, unknown>, fail: (what: string) => never): ForkSpot {
  const { token, price, path } = row
  if (!addressOnly(token, "address")) fail("token must be { address }")
  if (!addressOnly(price, "feed")) fail("price must be { feed: <Chainlink USD feed> }")
  const hops = Array.isArray(path) ? (path as Record<string, unknown>[]) : []
  const wellFormed = hops.every(
    (hop) =>
      Object.keys(hop ?? {}).length === 2 &&
      Number.isInteger(hop.fee) &&
      (hop.fee as number) > 0 &&
      (hop.fee as number) <= MAX_POOL_FEE &&
      isAddress(String(hop.token)),
  )
  if (!hops.length || hops.length > 4 || !wellFormed) {
    fail("path must be 1 to 4 hops of { fee, token }, from USDC")
  }
  const held = (token as { address: string }).address.toLowerCase()
  if (String(hops.at(-1)!.token).toLowerCase() !== held) fail("path must end at the token")
  return row as unknown as ForkSpot
}

function sandboxVault(row: Record<string, unknown>, fail: (what: string) => never): SandboxVault {
  const { conversion, vault } = row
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
  return row as unknown as SandboxVault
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

/** A spot asset the deploy placed: its bridge, the feed that prices it, and its swap path. */
export interface DeployedSpot {
  tag: string
  conversion: SpotConversion
  token: Address
  portal: Address
  l2Token: string
  deployedAtBlock: string
  feed: Address
  path?: SwapHop[]
}

/**
 * Each spot asset, with a Portal of its token from `deployPortal`. A USDS asset gets a mock feed at
 * its price, and a sandbox without Sky has no USDS, so deploys none. A fork asset takes its frozen
 * feed, and one with none is left out.
 */
export async function deploySpots(params: {
  client: ExtendedViemWalletClient
  /** Sky's USDS. */
  usds: Address | undefined
  /** Each fork asset's frozen feed, by tag. */
  frozen: ReadonlyMap<string, Address>
  spots: readonly SandboxSpot[]
  deployPortal: (underlying: Address) => Promise<{ portal: Address; l2Token: string }>
}): Promise<DeployedSpot[]> {
  const { client, usds, frozen } = params
  const held = async (spot: SandboxSpot) => {
    if (isForkSpot(spot)) {
      const feed = frozen.get(spot.tag)
      return feed && { token: spot.token.address, feed, path: spot.path }
    }
    if (!usds) {
      console.log(`Skipping spot asset ${spot.tag}: the sandbox deploys no Sky, so has no USDS`)
      return undefined
    }
    const feed = await deployMockFeed(client, feedAnswer(spot.price.mock)!)
    return { token: usds, feed: feed.toString() as Address }
  }
  const deployed: DeployedSpot[] = []
  for (const spot of params.spots) {
    const asset = await held(spot)
    if (!asset) continue
    console.log(`Deploying the portal of ${spot.name} (${spot.tag})...`)
    const deployedAtBlock = String(await client.getBlockNumber())
    const { portal, l2Token } = await params.deployPortal(asset.token)
    deployed.push({
      tag: spot.tag,
      conversion: spot.conversion,
      portal,
      l2Token,
      deployedAtBlock,
      ...asset,
    })
  }
  return deployed
}
