/**
 * The sandbox's holdings, from `holdings.json`, each over the fee token's bridge or a spot holding's.
 * A yield holding's share is a MockVault the deploy makes (`mock`, the share symbol), a bridge the
 * deployment already has (`bridge`, its row key), or a vault already on L1 (`address`); a spot
 * holding names its L1 token. The deploy skips one whose token has no code on this L1.
 */
import { existsSync, readFileSync } from "fs"
import { fileURLToPath } from "url"
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import { CONVERSION_KINDS, TERMS_KINDS, holdingFeatureKey } from "@obsidion/core/oxide"
import type { ConversionKind, TermsKind } from "@obsidion/core/oxide"
import { readTokenPrice } from "@obsidion/sdk"
import { erc20Abi, erc4626Abi, isAddress } from "viem"
import type { Abi, Address, Hex, PublicClient } from "viem"
import type { SandboxBridgeOutputs, SandboxFeature } from "../sandboxManifest.js"
import { SANDBOX_HOLDINGS_PATH } from "../sandboxPaths.js"
import { WalletError } from "@obsidion/core/errors"

const ARTIFACT = fileURLToPath(
  new URL("../../contracts/out/MockVault.sol/MockVault.json", import.meta.url),
)
const TAG = /^[a-z0-9]+(-[a-z0-9]+)*$/

export type VaultShare = { mock: string } | { bridge: string } | { address: Address }

interface HoldingCommon {
  tag: string
  name: string
  riskText: string
  conversion: ConversionKind
}

export interface SandboxYieldHolding extends HoldingCommon {
  kind: "yield"
  terms: TermsKind
  share: VaultShare
  /** Where the wallet reads the rate; without one it shows none. */
  yield?: { kind: "sky-ssr" | "sharePrice" }
  /** The tag of the spot holding listed before it that it moves to and from; Main's when absent. */
  base?: string
}

export interface SandboxSpotHolding extends HoldingCommon {
  kind: "spot"
  /** What it shows as, such as ETH for WETH; the token's own symbol when absent. */
  symbol?: string
  token: Address
  /** The token's USD feed, which bounds a swap's `minOut`. */
  feed?: Address
  pair: {
    /** A `UniswapV3` swap's pool hops from USDC: `<fee>(:<token>:<fee>)*`. */
    path?: string
    /** Direct pools to other tokens: `<token>:<fee>(,<token>:<fee>)*`. */
    direct?: string
  }
}

export type SandboxHolding = SandboxYieldHolding | SandboxSpotHolding

/** A holding's bridge, when the deploy made one, and its feature. */
export interface DeployedHolding {
  /** `holdingFeatureKey`: the feature is `fea-<key>-<label>`. */
  key: string
  bridge?: Omit<SandboxBridgeOutputs, BridgePeriphery>
  feature: SandboxFeature
}

/** The forwarding-table row of each spot holding's bridge: a SIPA sweeps its token there. */
export function tokenSipaRows(
  holdings: readonly DeployedHolding[],
): { token: Address; portal: Address; priceFeed?: Address }[] {
  return holdings.flatMap(({ key, bridge, feature }) => {
    if (!key.startsWith(holdingFeatureKey("spot", "")) || !bridge) return []
    const priceFeed = feature.variables?.priceFeed as Address | undefined
    const row = { token: bridge.token as Address, portal: bridge.portal as Address }
    return [priceFeed ? { ...row, priceFeed } : row]
  })
}

/** The spot holdings' USD feeds. */
export const holdingFeeds = (holdings: readonly SandboxHolding[]): Address[] =>
  holdings.flatMap((h) => (h.kind === "spot" && h.feed ? [h.feed] : []))

/**
 * A token row's sweep tip: `usd` (18 decimals, the fee token's tip read as dollars) in the row's
 * token at its feed, so every row tips the same value. A token without a feed counts as one USD.
 */
export async function tokenSweepTip(
  client: Pick<PublicClient, "readContract" | "getBlock">,
  token: Address,
  priceFeed: Address | undefined,
  usd: bigint,
): Promise<bigint> {
  const decimals = await client.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "decimals",
  })
  const usdPerToken = priceFeed
    ? (await readTokenPrice(client, { kind: "feed", feed: priceFeed, decimals })).usdPerToken
    : 10n ** 18n
  const tip = (usd * 10n ** BigInt(decimals)) / usdPerToken
  return tip > 0n ? tip : 1n
}

type BridgePeriphery =
  | "depositSubsidy"
  | "withdrawalSubsidy"
  | "proverSubsidy"
  | "plainWithdrawalExecutor"

/** The compiled MockVault. */
export function mockVaultArtifact(): { abi: Abi; bytecode: Hex } {
  if (!existsSync(ARTIFACT)) {
    throw new WalletError(
      "config.invalid",
      `${ARTIFACT} is missing: run \`pnpm --filter @obsidion/sandbox-env build\` (needs Foundry)`,
    )
  }
  const { abi, bytecode } = JSON.parse(readFileSync(ARTIFACT, "utf8"))
  return { abi, bytecode: bytecode.object }
}

export function readSandboxHoldings(path = SANDBOX_HOLDINGS_PATH): SandboxHolding[] {
  const list: unknown = JSON.parse(readFileSync(path, "utf8"))
  if (!Array.isArray(list))
    throw new WalletError("config.invalid", `${path}: expected a list of holdings`)
  const holdings = list.map((entry, i) => sandboxHolding(entry, `${path}[${i}]`))
  const tags = new Set(holdings.map((holding) => holding.tag))
  if (tags.size !== holdings.length)
    throw new WalletError("config.invalid", `${path} lists a tag twice`)
  holdings.forEach((holding, i) => {
    if (holding.kind !== "yield" || holding.base === undefined) return
    const { base } = holding
    if (!holdings.slice(0, i).some((h) => h.kind === "spot" && h.tag === base)) {
      throw new WalletError(
        "config.invalid",
        `${path}[${i}]: base ${base} is no spot holding listed before it`,
      )
    }
  })
  return holdings
}

const isMember = <T extends string>(list: readonly T[], value: unknown): value is T =>
  list.includes(value as T)

function sandboxHolding(entry: unknown, where: string): SandboxHolding {
  const fields = (entry ?? {}) as Record<string, unknown>
  const { kind, tag, name, riskText, conversion } = fields
  const fail = (what: string): never => {
    throw new WalletError("config.invalid", `${where}: ${what}`)
  }
  if (kind !== "yield" && kind !== "spot") fail(`kind ${String(kind)} is none of yield, spot`)
  if (typeof tag !== "string" || !TAG.test(tag)) fail(`tag ${String(tag)} is not kebab-case`)
  if (typeof name !== "string" || !name) fail("name is missing")
  if (typeof riskText !== "string" || !riskText) fail("riskText is missing")
  if (!isMember(CONVERSION_KINDS, conversion)) {
    fail(`conversion ${String(conversion)} is none of ${CONVERSION_KINDS.join(", ")}`)
  }
  if (kind === "yield") yieldHolding(fields, fail)
  else spotHolding(fields, fail)
  return entry as SandboxHolding
}

function yieldHolding(fields: Record<string, unknown>, fail: (what: string) => never): void {
  const { terms, share, yield: rate, base } = fields
  if (!isMember(TERMS_KINDS, terms)) fail(`terms ${String(terms)} are none of ${TERMS_KINDS}`)
  const rateKind = (rate as { kind?: unknown } | undefined)?.kind
  if (rate !== undefined && rateKind !== "sky-ssr" && rateKind !== "sharePrice") {
    fail(`yield ${JSON.stringify(rate)} is none of { kind: "sky-ssr" }, { kind: "sharePrice" }`)
  }
  if (base !== undefined && !(typeof base === "string" && TAG.test(base))) {
    fail(`base ${String(base)} is not a tag`)
  }
  const shares = Object.entries((share ?? {}) as Record<string, unknown>)
  const [shareKind, value] = shares[0] ?? []
  const valid =
    shares.length === 1 &&
    typeof value === "string" &&
    (shareKind === "mock" ||
      shareKind === "bridge" ||
      (shareKind === "address" && isAddress(value)))
  if (!valid) fail("share must be one of { mock: <symbol> }, { bridge: <key> }, { address }")
}

function spotHolding(fields: Record<string, unknown>, fail: (what: string) => never): void {
  const { symbol, token, feed, pair } = fields
  if (symbol !== undefined && !(typeof symbol === "string" && symbol)) fail("symbol is blank")
  if (!(typeof token === "string" && isAddress(token))) fail(`token ${String(token)}`)
  if (feed !== undefined && !(typeof feed === "string" && isAddress(feed))) {
    fail(`feed ${String(feed)} is not an address`)
  }
  const { path, direct, ...rest } = (pair ?? {}) as Record<string, unknown>
  if (typeof pair !== "object" || pair === null || Object.keys(rest).length) {
    fail("pair must be { path?, direct? }")
  }
  if (path !== undefined && typeof path !== "string") fail(`pair.path ${String(path)}`)
  if (direct !== undefined && typeof direct !== "string") fail(`pair.direct ${String(direct)}`)
}

/**
 * Each holding's feature over its base: Main's bridge, or the spot holding it names. A holding
 * whose token has no bridge gets a Portal from `deployPortal`, as bridge `tag`; a `None` yield
 * holding must hold its base's token.
 */
export async function deployHoldings(params: {
  client: ExtendedViemWalletClient
  /** Turns the mock vaults' knobs. */
  owner: EthAddress
  main: { key: string; token: Address }
  /** The deployment's other bridges. */
  bridgeKeys: readonly string[]
  holdings: readonly SandboxHolding[]
  deployPortal: (underlying: Address) => Promise<{ portal: EthAddress; l2Token: string }>
  /** The feed a spot holding's feature names for `priceFeed`. */
  priceFeed?: (feed: Address) => Promise<Address>
}): Promise<DeployedHolding[]> {
  const deployed: DeployedHolding[] = []
  const spots = new Map<string, { key: string; token: Address }>()
  for (const holding of params.holdings) {
    const key = holdingFeatureKey(holding.kind, holding.tag)
    const base = holding.kind === "yield" && holding.base ? spots.get(holding.base) : params.main
    if (!base) {
      console.log(`Skipping holding ${holding.tag}: its base was skipped`)
      continue
    }
    const feed =
      holding.kind === "spot" && holding.feed
        ? await (params.priceFeed?.(holding.feed) ?? holding.feed)
        : undefined
    const pair = holding.kind === "spot" ? holding.pair : {}
    const feature = (held: string): SandboxFeature => ({
      project: "position",
      bridges: { main: base.key, position: held },
      contracts: {},
      variables: {
        conversion: holding.conversion,
        ...(feed ? { priceFeed: feed } : {}),
        ...(pair.path ? { path: pair.path } : {}),
        ...(pair.direct ? { pairs: pair.direct } : {}),
      },
    })
    if (holding.kind === "yield" && "bridge" in holding.share) {
      if (!params.bridgeKeys.includes(holding.share.bridge)) {
        throw new WalletError(
          "config.invalid",
          `holding ${holding.tag} rides bridge ${holding.share.bridge}, which is not deployed`,
        )
      }
      deployed.push({ key, feature: feature(holding.share.bridge) })
      continue
    }
    const token = await heldToken(params, holding, base.token)
    if (!token) {
      console.log(`Skipping holding ${holding.tag}: its token has no code on this L1`)
      continue
    }
    if (holding.kind === "yield" && holding.conversion === "None") {
      const asset = await params.client.readContract({
        address: token,
        abi: erc4626Abi,
        functionName: "asset",
      })
      if (asset.toLowerCase() !== base.token.toLowerCase()) {
        throw new WalletError(
          "holding.mismatch",
          `holding ${holding.tag} holds ${asset}, not its base's token ${base.token}`,
        )
      }
    }
    console.log(`Deploying the portal of holding ${holding.tag}...`)
    const deployedAtBlock = String(await params.client.getBlockNumber())
    const { portal, l2Token } = await params.deployPortal(token)
    if (holding.kind === "spot") spots.set(holding.tag, { key: holding.tag, token })
    deployed.push({
      key,
      bridge: { key: holding.tag, token, portal: portal.toString(), l2Token, deployedAtBlock },
      feature: feature(holding.tag),
    })
  }
  return deployed
}

/** The holding's L1 token; a mock share is a MockVault of `asset`. */
async function heldToken(
  params: { client: ExtendedViemWalletClient; owner: EthAddress },
  holding: SandboxHolding,
  asset: Address,
): Promise<Address | undefined> {
  const address =
    holding.kind === "spot"
      ? holding.token
      : "address" in holding.share
      ? holding.share.address
      : undefined
  if (address) {
    const code = await params.client.getCode({ address })
    return code && code !== "0x" ? address : undefined
  }
  if (holding.kind !== "yield" || !("mock" in holding.share)) return undefined
  const { abi, bytecode } = mockVaultArtifact()
  const { address: mock } = await deployL1Contract(params.client, abi, bytecode, [
    asset,
    holding.name,
    holding.share.mock,
    params.owner.toString(),
  ])
  return mock.toString() as Address
}
