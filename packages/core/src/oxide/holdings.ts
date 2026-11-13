// A holding is a private balance on its own bridge, moved to and from its base's bridge. The
// pinned deployment's features say which holdings exist: a `sky` feature is Sky's savings, moved
// through an escrow per move; a `position` feature is a vault, moved through the deployment's one
// `multistep` executor. A savings portal the profile names under its own id is a vault too, and an
// invest portal it names is a spot holding on the executor. A swap between Sky's savings and a
// vault runs on the executor too. The profile's `holdings` say which savings the wallet shows, and
// its `invest` which spot holdings. A profile that names no holdings shows Sky's savings on the
// pinned bridge, unless its savings portals leave them out.

import type { Failure } from "../errors/index.js"
import { isWellFormedNonZeroL1Address } from "./address.js"
import { bridgeByPortal, featureBridge } from "./deployment.js"
import type { OxideBridge, OxideDeployment, OxideFeature } from "./deployment.js"

/** `yield`: worth its base, which it accrues. `spot`: the asset itself, priced in dollars. */
export const HOLDING_KINDS = ["yield", "spot"] as const
export type HoldingKind = (typeof HOLDING_KINDS)[number]

/** How a holding's token takes and returns its base's asset. `none`: it is the asset. */
export const TERMS_KINDS = ["erc4626", "none"] as const
export type TermsKind = (typeof TERMS_KINDS)[number]

/** How a move turns the base's token into the held bridge's asset and back. */
export const CONVERSION_KINDS = ["None", "DaiUsds", "Psm", "UniswapV3"] as const
export type ConversionKind = (typeof CONVERSION_KINDS)[number]

export const PRICE_KINDS = ["chainlink"] as const

/**
 * Where a spot holding's dollar price is read. `chainlink`: a USD feed, 8 decimals, answering at
 * least hourly.
 */
export type PriceSource = { kind: "chainlink"; feed: string }

/** One pool of a swap path: its fee tier and the token it pays. */
export interface SwapHop {
  fee: number
  token: string
}

export interface SpotTerms {
  price: PriceSource
  /** For `UniswapV3`, hops from USDC to the held token, the last paying it; empty otherwise. */
  path: readonly SwapHop[]
  /** The most a swap may pay under the price at quote time. */
  maxSlippageBps: number
  /** Direct pools from the held token to another token, each one hop. */
  pairs?: readonly SwapHop[]
}

export const DEFAULT_SPOT_SLIPPAGE_BPS = 200

interface HoldingCommon {
  /** The feature's id, e.g. `fea-sky-v6`: what the profile lists and a holding is picked by. */
  id: string
  /** The held bridge's L2 token: the token the holding's balance is in. */
  l2Token: string
  /** The bridge moves go to and from. */
  base: OxideBridge
  /** The bridge of the token the holding holds. */
  held: OxideBridge
  conversion: ConversionKind
}

type YieldTerms = { kind: "yield"; terms: "erc4626" }
type SpotFields = { kind: "spot"; terms: "none"; spot: SpotTerms }

/** Each move runs through an escrow of `factory`; a move out's burn pays `withdrawalExecutor`. */
export type SkyEscrowHolding = HoldingCommon &
  YieldTerms & {
    rail: "skyEscrow"
    escrow: { factory: string; withdrawalExecutor: string }
    /**
     * The holding on the deployment's executor, when it has every adapter Sky's steps need: what a
     * swap to or from a vault runs through. Moves in and out stay on the escrow.
     */
    executorView?: ExecutorHolding
  }

/** The deployment's `MultiStepExecutor`, from its `multistep` feature. */
export interface MultiStepExecutor {
  /** The feature's id. */
  id: string
  address: string
  /** Each usable `<kind>Adapter` contract of the feature, by kind, e.g. `erc4626`. */
  adapters: Readonly<Record<string, string>>
}

/** Moves run through the deployment's `MultiStepExecutor`. */
export type ExecutorHolding = HoldingCommon &
  (YieldTerms | SpotFields) & {
    rail: "executor"
    executor: MultiStepExecutor
  }

export type SpotHolding = Extract<ExecutorHolding, { kind: "spot" }>

export type Holding = SkyEscrowHolding | ExecutorHolding

export const isSpot = (h: Holding): h is SpotHolding => h.kind === "spot"

/** A feature or profile entry left out, and why. */
export interface RejectedHolding extends Failure {
  /** The feature's id, or the profile's for a portal it names. */
  id: string
  /** The role, bridge, contract or value at fault. */
  detail: string
}

export interface DeploymentHoldings {
  /** Manifest order. */
  holdings: readonly Holding[]
  rejected: readonly RejectedHolding[]
  /** The id of the holding a profile that names none lists. */
  listedByDefault?: string
}

/** The holdings the wallet lists, one per L2 token. */
export interface HoldingCatalog {
  /** Profile order. */
  holdings: readonly Holding[]
}

/** The manifest project of Sky's features. */
export const SKY_PROJECT = "sky"

/** The roles a Sky feature binds its bridges in. */
export const SKY_ROLES = { base: "dai", held: "sUsds" } as const

/** The manifest project of a vault's feature. The manifest's id of one is `fea-vault-<tag>`. */
export const VAULT_PROJECT = "position"

/** The roles a vault feature binds its bridges in. */
export const VAULT_ROLES = { base: "main", held: "position" } as const

/** The manifest project of the deployment's `MultiStepExecutor` and its adapters. */
export const EXECUTOR_PROJECT = "multistep"

/** The executor adapters every executor move runs through, beside its terms' and conversion's. */
const MOVE_ADAPTERS = ["portalDeposit"] as const

const TERMS_ADAPTERS: Readonly<Record<TermsKind, readonly string[]>> = {
  erc4626: ["erc4626"],
  none: [],
}

/** The executor adapters each conversion steps through. */
export const CONVERSION_ADAPTERS: Readonly<Record<ConversionKind, readonly string[]>> = {
  None: [],
  DaiUsds: ["skyConverter"],
  Psm: ["makerPsm", "uniswapV3"],
  UniswapV3: ["makerPsm", "uniswapV3"],
}

/** The conversions a vault moves through. A swap path is a spot holding's alone. */
const VAULT_CONVERSIONS = ["None", "DaiUsds", "Psm"] as const satisfies readonly ConversionKind[]

/** A Uniswap V3 pool's fee, in hundredths of a bip, is under this. */
const POOL_FEE_LIMIT = 1_000_000

const VAULT_ID = /^fea-vault-./
const ADAPTER_CONTRACT = /^(.+)Adapter$/

type Problem = Omit<RejectedHolding, "id">

const isMember = <T extends string>(values: readonly T[], value: unknown): value is T =>
  (values as readonly unknown[]).includes(value)

function roleBridge(
  deployment: OxideDeployment,
  feature: OxideFeature,
  role: string,
): OxideBridge | Problem {
  const id = feature.bridges[role]
  if (id === undefined) return { code: "holding.missingRole", detail: role }
  return (
    featureBridge(deployment, feature, role) ?? {
      code: "holding.unknownBridge",
      detail: `${role} ${id}`,
    }
  )
}

/** The executor adapter `holding`'s moves need that `executor` lacks. */
function missingAdapter(
  executor: MultiStepExecutor,
  { terms, conversion }: { terms: TermsKind; conversion: ConversionKind },
): string | undefined {
  const needs = [...MOVE_ADAPTERS, ...TERMS_ADAPTERS[terms], ...CONVERSION_ADAPTERS[conversion]]
  return needs.find((kind) => executor.adapters[kind] === undefined)
}

/** `executor`, when it has every adapter a holding of `terms` and `conversion` steps through. */
function executorFor(
  executor: MultiStepExecutor | Problem,
  needs: { terms: TermsKind; conversion: ConversionKind },
): MultiStepExecutor | Problem {
  if ("code" in executor) return executor
  const missing = missingAdapter(executor, needs)
  if (missing === undefined) return executor
  return { code: "holding.unusableAddress", detail: `${executor.id} ${missing}Adapter` }
}

/**
 * Sky's savings: sUSDS on its bridge, moved to and from DAI through the factory's escrows, and on
 * `executor` when it can run their steps.
 */
function skyHolding(
  deployment: OxideDeployment,
  feature: OxideFeature,
  executor: MultiStepExecutor | Problem | undefined,
): SkyEscrowHolding | Problem {
  const base = roleBridge(deployment, feature, SKY_ROLES.base)
  if ("code" in base) return base
  const held = roleBridge(deployment, feature, SKY_ROLES.held)
  if ("code" in held) return held
  const { skyEscrowFactory: factory, skyWithdrawalExecutor: withdrawalExecutor } = feature.contracts
  if (!isWellFormedNonZeroL1Address(factory)) {
    return { code: "holding.unusableAddress", detail: "skyEscrowFactory" }
  }
  if (!isWellFormedNonZeroL1Address(withdrawalExecutor)) {
    return { code: "holding.unusableAddress", detail: "skyWithdrawalExecutor" }
  }
  const common = {
    id: feature.id,
    kind: "yield",
    l2Token: held.l2Token,
    base,
    held,
    terms: "erc4626",
    conversion: "DaiUsds",
  } as const
  const view = executor && executorFor(executor, common)
  return {
    ...common,
    rail: "skyEscrow",
    escrow: { factory, withdrawalExecutor },
    ...(view && !("code" in view)
      ? { executorView: { ...common, rail: "executor", executor: view } }
      : {}),
  }
}

function multiStepExecutor(feature: OxideFeature): MultiStepExecutor | Problem {
  const { multiStepExecutor: address } = feature.contracts
  if (!isWellFormedNonZeroL1Address(address)) {
    return { code: "holding.unusableAddress", detail: "multiStepExecutor" }
  }
  const adapters: Record<string, string> = {}
  for (const [name, adapter] of Object.entries(feature.contracts)) {
    const kind = ADAPTER_CONTRACT.exec(name)?.[1]
    if (kind !== undefined && isWellFormedNonZeroL1Address(adapter)) adapters[kind] = adapter
  }
  return { id: feature.id, address, adapters }
}

/**
 * The deployment's executor, or why it has none. Two `multistep` features reject both: a move must
 * not guess which executor its route runs on.
 */
function deploymentExecutor(
  features: readonly OxideFeature[],
  rejected: RejectedHolding[],
): MultiStepExecutor | Problem {
  const all = features.filter((feature) => feature.project === EXECUTOR_PROJECT)
  if (all.length > 1) {
    const detail = all.map((feature) => feature.id).join(", ")
    for (const { id } of all) rejected.push({ id, code: "holding.duplicateExecutor", detail })
    return { code: "holding.noExecutor", detail }
  }
  const [feature] = all
  if (!feature) return { code: "holding.noExecutor", detail: EXECUTOR_PROJECT }
  const read = multiStepExecutor(feature)
  if (!("code" in read)) return read
  rejected.push({ id: feature.id, ...read })
  return { code: "holding.noExecutor", detail: feature.id }
}

/** A vault: its shares on their bridge, moved to and from its base through the executor. */
function vaultHolding(
  deployment: OxideDeployment,
  feature: OxideFeature,
  executor: MultiStepExecutor | Problem,
  named: boolean,
): ExecutorHolding | Problem {
  if (!named && !VAULT_ID.test(feature.id)) {
    return { code: "holding.unsupported", detail: feature.id }
  }
  const base = roleBridge(deployment, feature, VAULT_ROLES.base)
  if ("code" in base) return base
  const held = roleBridge(deployment, feature, VAULT_ROLES.held)
  if ("code" in held) return held
  const { conversion } = feature.variables
  if (!isMember(VAULT_CONVERSIONS, conversion)) {
    return { code: "holding.unsupported", detail: `conversion ${String(conversion)}` }
  }
  const terms = "erc4626"
  const runs = executorFor(executor, { terms, conversion })
  if ("code" in runs) return runs
  return {
    id: feature.id,
    kind: "yield",
    l2Token: held.l2Token,
    base,
    held,
    terms,
    conversion,
    rail: "executor",
    executor: runs,
  }
}

/**
 * A savings portal the profile names: `portal`'s token held over `base`'s. An entry lasts as long
 * as an account may hold its shares: without it the holding and its open moves are gone.
 */
export interface SavingsPortal {
  /** The holding's id: a manifest holding feature's, or a name the profile gives it. */
  id: string
  portal: string
  base: string
  /** One of {@link VAULT_CONVERSIONS}; another value is rejected as unsupported. */
  conversion: string
}

/** The vault feature of each of `savings` that no manifest feature has the id of. */
function namedVaults(
  deployment: OxideDeployment,
  savings: readonly SavingsPortal[],
): OxideFeature[] {
  const manifest = deployment.features ?? []
  return savings.flatMap(({ id, portal, base, conversion }) => {
    const held = bridgeByPortal(deployment, portal)?.id
    const main = bridgeByPortal(deployment, base)?.id
    if (!held || !main || manifest.some((feature) => feature.id === id)) return []
    return [
      {
        id,
        project: VAULT_PROJECT,
        bridges: { [VAULT_ROLES.base]: main, [VAULT_ROLES.held]: held },
        contracts: {},
        variables: { conversion },
      },
    ]
  })
}

/**
 * An investing asset the profile names: `portal`'s token, bought from `base`'s. The profile is
 * outside data, so {@link deploymentHoldings} reads each entry as unchecked.
 */
export interface InvestPortal {
  id: string
  portal: string
  base: string
  /** A {@link ConversionKind}; another value rejects the holding. */
  conversion: string
  /** A {@link PriceSource}; an unknown kind rejects the holding, never the profile. */
  price: { kind: string } & Record<string, unknown>
  path?: readonly SwapHop[]
  maxSlippageBps?: number
  pairs?: readonly SwapHop[]
}

/** An invest entry as read: its id and portals are strings, the rest is unchecked. */
type UncheckedInvestPortal = Pick<InvestPortal, "id" | "portal" | "base"> & {
  [K in Exclude<keyof InvestPortal, "id" | "portal" | "base">]?: unknown
}

function uncheckedInvestPortal(entry: unknown): UncheckedInvestPortal | undefined {
  if (typeof entry !== "object" || entry === null) return undefined
  const read = entry as Record<string, unknown>
  const { id, portal, base } = read
  if (typeof id !== "string" || typeof portal !== "string" || typeof base !== "string") {
    return undefined
  }
  return { ...read, id, portal, base }
}

/** An invest portal whose bridges the deployment has. */
interface InvestEntry {
  entry: UncheckedInvestPortal
  base: OxideBridge
  held: OxideBridge
}

/** The entries of `invest` whose bridges the deployment has. One without string ids names none. */
function investEntries(deployment: OxideDeployment, invest: readonly unknown[]): InvestEntry[] {
  return invest.flatMap((raw) => {
    const entry = uncheckedInvestPortal(raw)
    if (!entry) return []
    const held = bridgeByPortal(deployment, entry.portal)
    const base = bridgeByPortal(deployment, entry.base)
    return held && base ? [{ entry, base, held }] : []
  })
}

/** The L2 token of each Sky or vault feature, usable or not. */
function savingsTokens(
  deployment: OxideDeployment,
  features: readonly OxideFeature[],
): Set<string> {
  const roles: Readonly<Record<string, string>> = {
    [SKY_PROJECT]: SKY_ROLES.held,
    [VAULT_PROJECT]: VAULT_ROLES.held,
  }
  const tokens = features.flatMap((feature) => {
    const role = roles[feature.project]
    const held = role === undefined ? undefined : featureBridge(deployment, feature, role)
    return held ? [held.l2Token.toLowerCase()] : []
  })
  return new Set(tokens)
}

function priceSource(price: unknown): PriceSource | Problem {
  const { kind, feed } =
    typeof price === "object" && price !== null ? (price as Record<string, unknown>) : {}
  if (!isMember(PRICE_KINDS, kind)) {
    return { code: "holding.unsupported", detail: `price ${String(kind)}` }
  }
  if (!isWellFormedNonZeroL1Address(feed)) {
    return { code: "holding.unusableAddress", detail: "price" }
  }
  return { kind, feed }
}

function isHop(hop: unknown): hop is SwapHop {
  if (typeof hop !== "object" || hop === null) return false
  const { fee, token } = hop as Record<string, unknown>
  return (
    typeof fee === "number" &&
    Number.isInteger(fee) &&
    fee > 0 &&
    fee < POOL_FEE_LIMIT &&
    isWellFormedNonZeroL1Address(token)
  )
}

/** `hops` with only their fee and token, or undefined when any is malformed. */
function swapHops(hops: unknown): SwapHop[] | undefined {
  if (!Array.isArray(hops) || !hops.every(isHop)) return undefined
  return hops.map(({ fee, token }) => ({ fee, token }))
}

function swapPath(
  conversion: ConversionKind,
  held: OxideBridge,
  path: unknown = [],
): SwapHop[] | Problem {
  const hops = swapHops(path)
  const ends =
    conversion === "UniswapV3"
      ? hops?.at(-1)?.token.toLowerCase() === held.underlying.toLowerCase()
      : hops?.length === 0
  return hops && ends ? hops : { code: "holding.unusableAddress", detail: "path" }
}

/**
 * An investing asset: its token on its bridge, bought from and sold to its base on `executor`. Its
 * id may name no other holding, and its token no Savings feature's.
 */
function spotHolding(
  { entry, base, held }: InvestEntry,
  executor: MultiStepExecutor | Problem,
  taken: { ids: ReadonlySet<string>; savingsTokens: ReadonlySet<string> },
): SpotHolding | Problem {
  if (taken.ids.has(entry.id)) return { code: "holding.unsupported", detail: entry.id }
  if (taken.savingsTokens.has(held.l2Token.toLowerCase())) {
    return { code: "holding.unsupported", detail: `portal ${entry.portal}` }
  }
  const { conversion, maxSlippageBps: bps = DEFAULT_SPOT_SLIPPAGE_BPS } = entry
  if (!isMember(CONVERSION_KINDS, conversion)) {
    return { code: "holding.unsupported", detail: `conversion ${String(conversion)}` }
  }
  const price = priceSource(entry.price)
  if ("code" in price) return price
  const path = swapPath(conversion, held, entry.path)
  if ("code" in path) return path
  const listed = entry.pairs !== undefined
  const pairs = listed ? swapHops(entry.pairs) : undefined
  if (listed && !pairs) return { code: "holding.unusableAddress", detail: "pairs" }
  if (typeof bps !== "number" || !Number.isInteger(bps) || bps < 1 || bps >= 10_000) {
    return { code: "holding.unsupported", detail: `maxSlippageBps ${String(bps)}` }
  }
  const terms = "none"
  const runs = executorFor(executor, { terms, conversion })
  if ("code" in runs) return runs
  return {
    id: entry.id,
    kind: "spot",
    l2Token: held.l2Token,
    base,
    held,
    terms,
    conversion,
    spot: { price, path, maxSlippageBps: bps, ...(pairs ? { pairs } : {}) },
    rail: "executor",
    executor: runs,
  }
}

/**
 * Every holding `deployment` lists: one per usable Sky or vault feature, one per vault of
 * `savings`, the profile's savings portals, under the id the profile gives it, then one per asset
 * of `invest`, its invest portals. An entry whose portals the deployment lacks adds none. A savings
 * entry that names a manifest feature keeps that feature's holding, and is rejected when the
 * feature is no holding or its portals differ. An invest entry may name neither. A deployment keeps
 * a feature listed after it moves to a new id, so several can hold one token. The catalog shows
 * one. A malformed feature or entry is rejected with its reason and never hides another.
 */
export function deploymentHoldings(
  deployment: OxideDeployment,
  savings: readonly SavingsPortal[] = [],
  invest: readonly InvestPortal[] = [],
): DeploymentHoldings {
  const named = namedVaults(deployment, savings)
  const features = [...(deployment.features ?? []), ...named]
  const spots = investEntries(deployment, invest)
  const holdings: Holding[] = []
  const rejected: RejectedHolding[] = []
  const vaults = features.some((feature) => feature.project === VAULT_PROJECT)
  const executor = vaults || spots.length > 0 ? deploymentExecutor(features, rejected) : undefined
  for (const feature of features) {
    const own = named.includes(feature)
    const entry = own ? undefined : savings.find(({ id }) => id === feature.id)
    const read =
      feature.project === SKY_PROJECT
        ? skyHolding(deployment, feature, vaults ? executor : undefined)
        : feature.project === VAULT_PROJECT && executor
        ? vaultHolding(deployment, feature, executor, own)
        : undefined
    if (read === undefined) {
      if (entry) rejected.push({ id: feature.id, code: "holding.unsupported", detail: feature.id })
    } else if ("code" in read) {
      rejected.push({ id: feature.id, ...read })
    } else {
      holdings.push(read)
      const differs = !entry
        ? undefined
        : bridgeByPortal(deployment, entry.portal) !== read.held
        ? "portal"
        : bridgeByPortal(deployment, entry.base) !== read.base
        ? "base"
        : undefined
      if (entry && differs) {
        const detail = `${differs} ${entry[differs]}`
        rejected.push({ id: feature.id, code: "holding.unknownBridge", detail })
      }
    }
  }
  if (executor) {
    const ids = new Set([...(deployment.features ?? []), ...savings].map(({ id }) => id))
    const taken = { ids, savingsTokens: savingsTokens(deployment, features) }
    for (const spot of spots) {
      const read = spotHolding(spot, executor, taken)
      if ("code" in read) rejected.push({ id: spot.entry.id, ...read })
      else holdings.push(read)
      ids.add(spot.entry.id)
    }
  }
  return { holdings, rejected }
}

/**
 * The pinned deployment's holdings, and the one a profile that names none lists: the first Sky
 * feature's, when it is usable and its base is the pinned bridge. A wallet whose profile carries
 * no list offers those savings, and no later Sky feature or other product in their place. With
 * `savings`, the profile's savings portals, Sky's savings are the default only when `savings`
 * names them.
 */
export function pinnedHoldings(
  { deployment, pinned }: { deployment: OxideDeployment; pinned: OxideBridge },
  savings?: readonly SavingsPortal[],
  invest?: readonly InvestPortal[],
): DeploymentHoldings {
  const read = deploymentHoldings(deployment, savings, invest)
  const first = deployment.features?.find((feature) => feature.project === SKY_PROJECT)
  const sky = read.holdings.find((holding) => holding.id === first?.id)
  if (!sky || sky.base.portal.toLowerCase() !== pinned.portal.toLowerCase()) return read
  if (savings && !savings.some(({ id }) => id === sky.id)) return read
  return { ...read, listedByDefault: sky.id }
}

const RAIL_RANK = { executor: 0, skyEscrow: 1 } as const

/** The holdings of `ids` that `keep` takes, one per L2 token, executor over escrow. */
function catalog(
  deployment: DeploymentHoldings,
  ids: readonly string[],
  keep: (holding: Holding) => boolean,
): HoldingCatalog {
  const lines = new Map<string, Holding>()
  for (const id of ids) {
    const holding = deployment.holdings.find((h) => h.id === id)
    if (!holding || !keep(holding)) continue
    const token = holding.l2Token.toLowerCase()
    const prior = lines.get(token)
    if (!prior || RAIL_RANK[holding.rail] < RAIL_RANK[prior.rail]) lines.set(token, holding)
  }
  return { holdings: [...lines.values()] }
}

/**
 * The savings the wallet lists, one per L2 token: those the profile's `listed` ids name, in its
 * order, where an empty list names none. A profile without a list takes the deployment's default.
 * An executor holding takes the line from an escrow one, else the first listed keeps it.
 */
export function holdingCatalog(
  deployment: DeploymentHoldings,
  listed: readonly string[] | undefined,
): HoldingCatalog {
  const { listedByDefault } = deployment
  const ids = listed ?? (listedByDefault === undefined ? [] : [listedByDefault])
  return catalog(deployment, ids, (holding) => !isSpot(holding))
}

/** The spot holdings `listed` names, in its order, the first per token; none without a list. */
export function investCatalog(
  deployment: DeploymentHoldings,
  listed: readonly string[] | undefined,
): HoldingCatalog {
  return catalog(deployment, listed ?? [], isSpot)
}
