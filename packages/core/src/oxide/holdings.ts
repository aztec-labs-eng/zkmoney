import type { Failure } from "../errors/index.js"
import { isWellFormedNonZeroL1Address } from "./address.js"
import { bridgeByPortal, featureBridge } from "./deployment.js"
import type { OxideBridge, OxideDeployment, OxideFeature } from "./deployment.js"

export const TERMS_KINDS = ["erc4626"] as const
export type TermsKind = (typeof TERMS_KINDS)[number]

export const CONVERSION_KINDS = ["None", "DaiUsds", "Psm"] as const
export type ConversionKind = (typeof CONVERSION_KINDS)[number]

interface HoldingCommon {
  id: string
  kind: "yield"
  l2Token: string
  base: OxideBridge
  held: OxideBridge
  terms: TermsKind
  conversion: ConversionKind
}

export interface SkyEscrowHolding extends HoldingCommon {
  rail: "skyEscrow"
  escrow: { factory: string; withdrawalExecutor: string }
  executorView?: ExecutorHolding
}

export interface MultiStepExecutor {
  id: string
  address: string
  adapters: Readonly<Record<string, string>>
}

export interface ExecutorHolding extends HoldingCommon {
  rail: "executor"
  executor: MultiStepExecutor
}

export type Holding = SkyEscrowHolding | ExecutorHolding

export interface RejectedHolding extends Failure {
  id: string
  detail: string
}

export interface DeploymentHoldings {
  holdings: readonly Holding[]
  rejected: readonly RejectedHolding[]
  listedByDefault?: string
}

export interface HoldingCatalog {
  holdings: readonly Holding[]
}

export const SKY_PROJECT = "sky"

export const SKY_ROLES = { base: "dai", held: "sUsds" } as const

export const VAULT_PROJECT = "position"

export const VAULT_ROLES = { base: "main", held: "position" } as const

export const EXECUTOR_PROJECT = "multistep"

const MOVE_ADAPTERS = ["portalDeposit"] as const

const TERMS_ADAPTERS: Readonly<Record<TermsKind, readonly string[]>> = { erc4626: ["erc4626"] }

export const CONVERSION_ADAPTERS: Readonly<Record<ConversionKind, readonly string[]>> = {
  None: [],
  DaiUsds: ["skyConverter"],
  Psm: ["makerPsm", "uniswapV3"],
}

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

function missingAdapter(
  executor: MultiStepExecutor,
  { terms, conversion }: Pick<HoldingCommon, "terms" | "conversion">,
): string | undefined {
  const needs = [...MOVE_ADAPTERS, ...TERMS_ADAPTERS[terms], ...CONVERSION_ADAPTERS[conversion]]
  return needs.find((kind) => executor.adapters[kind] === undefined)
}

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
  const viewed =
    executor !== undefined && !("code" in executor) && !missingAdapter(executor, common)
  return {
    ...common,
    rail: "skyEscrow",
    escrow: { factory, withdrawalExecutor },
    ...(viewed ? { executorView: { ...common, rail: "executor", executor } } : {}),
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

export function deploymentMultiStepExecutor(
  features: readonly OxideFeature[],
): MultiStepExecutor | undefined {
  const read = deploymentExecutor(features, [])
  return "code" in read ? undefined : read
}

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
  if (!isMember(CONVERSION_KINDS, conversion)) {
    return { code: "holding.unsupported", detail: `conversion ${String(conversion)}` }
  }
  if ("code" in executor) return executor
  const terms = "erc4626"
  const missing = missingAdapter(executor, { terms, conversion })
  if (missing !== undefined) {
    return { code: "holding.unusableAddress", detail: `${executor.id} ${missing}Adapter` }
  }
  return {
    id: feature.id,
    kind: "yield",
    l2Token: held.l2Token,
    base,
    held,
    terms,
    conversion,
    rail: "executor",
    executor,
  }
}

export interface SavingsPortal {
  id: string
  portal: string
  base: string
  conversion: string
}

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

export function deploymentHoldings(
  deployment: OxideDeployment,
  savings: readonly SavingsPortal[] = [],
): DeploymentHoldings {
  const named = namedVaults(deployment, savings)
  const features = [...(deployment.features ?? []), ...named]
  const holdings: Holding[] = []
  const rejected: RejectedHolding[] = []
  const executor = features.some(
    (feature) => feature.project === VAULT_PROJECT || feature.project === SKY_PROJECT,
  )
    ? deploymentExecutor(features, rejected)
    : undefined
  for (const feature of features) {
    const own = named.includes(feature)
    const entry = own ? undefined : savings.find(({ id }) => id === feature.id)
    const read =
      feature.project === SKY_PROJECT
        ? skyHolding(deployment, feature, executor)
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
  return { holdings, rejected }
}

export function pinnedHoldings(
  { deployment, pinned }: { deployment: OxideDeployment; pinned: OxideBridge },
  savings?: readonly SavingsPortal[],
): DeploymentHoldings {
  const read = deploymentHoldings(deployment, savings)
  const first = deployment.features?.find((feature) => feature.project === SKY_PROJECT)
  const sky = read.holdings.find((holding) => holding.id === first?.id)
  if (!sky || sky.base.portal.toLowerCase() !== pinned.portal.toLowerCase()) return read
  if (savings && !savings.some(({ id }) => id === sky.id)) return read
  return { ...read, listedByDefault: sky.id }
}

export const RAIL_RANK = { executor: 0, skyEscrow: 1 } as const

export function holdingCatalog(
  deployment: DeploymentHoldings,
  listed: readonly string[] | undefined,
): HoldingCatalog {
  const { listedByDefault } = deployment
  const ids = listed ?? (listedByDefault === undefined ? [] : [listedByDefault])
  const lines = new Map<string, Holding>()
  for (const id of ids) {
    const holding = deployment.holdings.find((h) => h.id === id)
    if (!holding) continue
    const token = holding.l2Token.toLowerCase()
    const prior = lines.get(token)
    if (!prior || RAIL_RANK[holding.rail] < RAIL_RANK[prior.rail]) lines.set(token, holding)
  }
  return { holdings: [...lines.values()] }
}
