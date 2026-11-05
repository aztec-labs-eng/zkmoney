/**
 * The sandbox's vault positions, from `vaults.json`. Each entry is a position over the fee token's bridge, as
 * `fea-<kind>-<tag>-<label>`: `vault` by default, or `token` for a plain token such as WETH. Its share is a MockVault the deploy makes (`mock`, the share symbol), a bridge the
 * deployment already has (`bridge`, its row key), or a vault already on L1 (`address`), which the deploy skips on an
 * L1 without it.
 */
import { existsSync, readFileSync } from "fs"
import { fileURLToPath } from "url"
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  POSITION_CONVERSIONS,
  type PositionConversion,
  type PositionKind,
} from "@obsidion/core/oxide"
import { readTokenPrice } from "@obsidion/sdk"
import { erc20Abi, erc4626Abi, isAddress, type Abi, type Address, type Hex } from "viem"
import type { PublicClient } from "viem"
import type { SandboxBridgeOutputs, SandboxFeature } from "../sandboxManifest.js"
import { SANDBOX_VAULTS_PATH } from "../sandboxPaths.js"

const ARTIFACT = fileURLToPath(
  new URL("../../contracts/out/MockVault.sol/MockVault.json", import.meta.url),
)
const TAG = /^[a-z0-9]+(-[a-z0-9]+)*$/

export type VaultShare = { mock: string } | { bridge: string } | { address: Address }

export interface SandboxVault {
  tag: string
  /** `vault` when absent. */
  kind?: PositionKind
  name: string
  /** What a token position shows as, such as ETH for WETH; the token's own symbol when absent. */
  symbol?: string
  riskText: string
  conversion: PositionConversion
  share: VaultShare
  /** The asset's USD feed, which bounds a swap's `minOut`. */
  priceFeed?: Address
  /** A `UniswapV3` swap's pool hops from USDC: `<fee>(:<token>:<fee>)*`. */
  path?: string
  /** A token position's direct pools to other tokens: `<token>:<fee>(,<token>:<fee>)*`. */
  pairs?: string
  /** Where the wallet reads the rate; without one it shows none. */
  yield?: { kind: "sky-ssr" | "sharePrice" }
}

/** The feature key the deploy names a position by: its feature is `fea-<key>-<label>`. */
export const positionFeatureKey = (vault: Pick<SandboxVault, "tag" | "kind">) =>
  `${vault.kind ?? "vault"}-${vault.tag}`

/** A vault's share bridge, when the deploy made one, and its position feature. */
export interface VaultPosition {
  /** {@link positionFeatureKey}. */
  key: string
  bridge?: Omit<SandboxBridgeOutputs, BridgePeriphery>
  feature: SandboxFeature
}

/** The forwarding-table row of each token position's bridge: a SIPA sweeps its token there. */
export function tokenSipaRows(
  positions: readonly VaultPosition[],
): { token: Address; portal: Address; priceFeed?: Address }[] {
  return positions.flatMap(({ key, bridge, feature }) => {
    if (!key.startsWith("token-") || !bridge) return []
    const priceFeed = feature.variables?.priceFeed as Address | undefined
    const row = { token: bridge.token as Address, portal: bridge.portal as Address }
    return [priceFeed ? { ...row, priceFeed } : row]
  })
}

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
    throw new Error(
      `${ARTIFACT} is missing: run \`pnpm --filter @obsidion/sandbox-env build\` (needs Foundry)`,
    )
  }
  const { abi, bytecode } = JSON.parse(readFileSync(ARTIFACT, "utf8"))
  return { abi, bytecode: bytecode.object }
}

export function readSandboxVaults(path = SANDBOX_VAULTS_PATH): SandboxVault[] {
  const list: unknown = JSON.parse(readFileSync(path, "utf8"))
  if (!Array.isArray(list)) throw new Error(`${path}: expected a list of vaults`)
  const vaults = list.map((entry, i) => sandboxVault(entry, `${path}[${i}]`))
  const tags = new Set(vaults.map((vault) => vault.tag))
  if (tags.size !== vaults.length) throw new Error(`${path} lists a tag twice`)
  return vaults
}

function sandboxVault(entry: unknown, where: string): SandboxVault {
  const {
    tag,
    kind,
    name,
    symbol,
    riskText,
    conversion,
    share,
    priceFeed,
    path,
    pairs,
    yield: rate,
  } = (entry ?? {}) as Record<string, unknown>
  const fail = (what: string): never => {
    throw new Error(`${where}: ${what}`)
  }
  if (typeof tag !== "string" || !TAG.test(tag)) fail(`tag ${String(tag)} is not kebab-case`)
  if (kind !== undefined && kind !== "vault" && kind !== "token") fail(`kind ${String(kind)}`)
  if (priceFeed !== undefined && !(typeof priceFeed === "string" && isAddress(priceFeed))) {
    fail(`priceFeed ${String(priceFeed)} is not an address`)
  }
  if (path !== undefined && typeof path !== "string") fail(`path ${String(path)}`)
  if (pairs !== undefined && typeof pairs !== "string") fail(`pairs ${String(pairs)}`)
  if (typeof name !== "string" || !name) fail("name is missing")
  if (symbol !== undefined && !(typeof symbol === "string" && symbol)) fail("symbol is blank")
  if (typeof riskText !== "string" || !riskText) fail("riskText is missing")
  if (!POSITION_CONVERSIONS.includes(conversion as PositionConversion)) {
    fail(`conversion ${String(conversion)} is none of ${POSITION_CONVERSIONS.join(", ")}`)
  }
  const rateKind = (rate as { kind?: unknown } | undefined)?.kind
  if (rate !== undefined && rateKind !== "sky-ssr" && rateKind !== "sharePrice") {
    fail(`yield ${JSON.stringify(rate)} is none of { kind: "sky-ssr" }, { kind: "sharePrice" }`)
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
  return entry as SandboxVault
}

/**
 * Each vault's position over the `main` bridge. A mock or L1 vault gets a share Portal from `deployPortal`, as
 * bridge `tag`; a `None` vault must hold the main token.
 */
export async function deployVaultPositions(params: {
  client: ExtendedViemWalletClient
  /** Turns the mock vaults' knobs. */
  owner: EthAddress
  main: { key: string; token: Address }
  /** The deployment's other bridges. */
  bridgeKeys: readonly string[]
  vaults: readonly SandboxVault[]
  deployPortal: (underlying: Address) => Promise<{ portal: EthAddress; l2Token: string }>
  /** The feed a position's feature names for `priceFeed`. */
  priceFeed?: (feed: Address) => Promise<Address>
}): Promise<VaultPosition[]> {
  const positions: VaultPosition[] = []
  for (const vault of params.vaults) {
    const key = positionFeatureKey(vault)
    const priceFeed =
      vault.priceFeed && (await (params.priceFeed?.(vault.priceFeed) ?? vault.priceFeed))
    const feature = (position: string): SandboxFeature => ({
      project: "position",
      bridges: { main: params.main.key, position },
      contracts: {},
      variables: {
        conversion: vault.conversion,
        ...(priceFeed ? { priceFeed } : {}),
        ...(vault.path ? { path: vault.path } : {}),
        ...(vault.pairs ? { pairs: vault.pairs } : {}),
      },
    })
    if ("bridge" in vault.share) {
      if (!params.bridgeKeys.includes(vault.share.bridge)) {
        throw new Error(
          `vault ${vault.tag} rides bridge ${vault.share.bridge}, which is not deployed`,
        )
      }
      positions.push({ key, feature: feature(vault.share.bridge) })
      continue
    }
    const { share } = vault
    const token = await shareToken(params, { ...vault, share })
    if (!token) {
      console.log(`Skipping vault ${vault.tag}: ${Object.values(share)[0]} has no code on this L1`)
      continue
    }
    if (vault.conversion === "None" && vault.kind !== "token") {
      const asset = await params.client.readContract({
        address: token,
        abi: erc4626Abi,
        functionName: "asset",
      })
      if (asset.toLowerCase() !== params.main.token.toLowerCase()) {
        throw new Error(
          `vault ${vault.tag} holds ${asset}, not the main token ${params.main.token}`,
        )
      }
    }
    console.log(`Deploying the share portal of vault ${vault.tag}...`)
    const deployedAtBlock = String(await params.client.getBlockNumber())
    const { portal, l2Token } = await params.deployPortal(token)
    positions.push({
      key,
      bridge: { key: vault.tag, token, portal: portal.toString(), l2Token, deployedAtBlock },
      feature: feature(vault.tag),
    })
  }
  return positions
}

async function shareToken(
  params: { client: ExtendedViemWalletClient; owner: EthAddress; main: { token: Address } },
  vault: SandboxVault & { share: { mock: string } | { address: Address } },
): Promise<Address | undefined> {
  if ("address" in vault.share) {
    const code = await params.client.getCode({ address: vault.share.address })
    return code && code !== "0x" ? vault.share.address : undefined
  }
  const { abi, bytecode } = mockVaultArtifact()
  const { address } = await deployL1Contract(params.client, abi, bytecode, [
    params.main.token,
    vault.name,
    vault.share.mock,
    params.owner.toString(),
  ])
  return address.toString() as Address
}
