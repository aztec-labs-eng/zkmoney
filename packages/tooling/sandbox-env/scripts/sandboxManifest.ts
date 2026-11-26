import { existsSync, readFileSync } from "fs"
import { resolve } from "path"
import dotenv from "dotenv"
import {
  SKY_PROJECT,
  SKY_ROLES,
  bridgeUnderlying,
  extractPinnedOxideEnvTuple,
  oxideManifestEntries,
  oxideManifestGroups,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { RELAYER_ENV_PATH } from "./sandboxPaths.js"

const SANDBOX_LABEL = "sandbox"
const ZERO_L1 = "0x" + "0".repeat(40)
const FULL_SHA = /^[0-9a-f]{40}$/
const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/

/** One bridge of a deployment, with the deployment's fields beside its own. */
type SandboxDeployment = Record<string, unknown> & { portal: string }

/** The sandbox edits one entry per bridge, a schema 4 document; it serves {@link sandboxManifestDocument}. */
interface SandboxManifest {
  schemaVersion: "4"
  deployments: SandboxDeployment[]
}

/** The fields one bridge of a schema 5 deployment carries; the rest are the deployment's. */
const BRIDGE_FIELDS = new Set([
  "bridgeId",
  "deployedAtBlock",
  "token",
  "underlying",
  "portal",
  "l2Token",
  "fpcFunder",
  "fpcBeneficiary",
  "fpcBeneficiarySalt",
  "proverSubsidy",
  "withdrawalSubsidy",
  "plainWithdrawalExecutor",
  "stablecoinWithdrawalExecutor",
  "stablecoinWithdrawalSubsidy",
  "firstProverProofSubmitter",
  "frozenNotesRefundVerifier",
  "frozenDepositsRefundVerifier",
  "unprocessedDepositRefundVerifier",
  "frozenNotesRefundVkSha256",
  "frozenDepositsRefundVkSha256",
  "unprocessedDepositRefundVkSha256",
  "depositSubsidy",
])

const sharedFields = (entry: SandboxDeployment): [string, unknown][] =>
  Object.entries(entry).filter(([key]) => !BRIDGE_FIELDS.has(key))

const bridgeFields = (entry: SandboxDeployment): Record<string, unknown> =>
  Object.fromEntries(Object.entries(entry).filter(([key]) => BRIDGE_FIELDS.has(key)))

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/**
 * The manifest the sandbox serves: schema 5, the entries of one label as the bridges of one deployment, in entry
 * order. The entries of a label must agree on every deployment field.
 */
export function sandboxManifestDocument(manifest: SandboxManifest): {
  schemaVersion: "5"
  deployments: Record<string, unknown>[]
} {
  const groups = new Map<unknown, SandboxDeployment[]>()
  for (const entry of manifest.deployments) {
    groups.set(entry.label, [...(groups.get(entry.label) ?? []), entry])
  }
  return {
    schemaVersion: "5",
    deployments: [...groups.values()].map((entries) => {
      const shared = Object.fromEntries(sharedFields(entries[0]!))
      for (const entry of entries.slice(1)) {
        const differs = sharedFields(entry).find(([key, value]) => !same(shared[key], value))
        if (differs || sharedFields(entry).length !== Object.keys(shared).length) {
          throw new Error(
            `sandbox deployment ${String(entry.label)}: bridge ${entry.portal} disagrees with ` +
              `${entries[0]!.portal} on ${differs?.[0] ?? "its deployment fields"}`,
          )
        }
      }
      return {
        ...shared,
        bridges: entries.map(bridgeFields),
      }
    }),
  }
}

/** One forwarding-table row's Portal and the periphery bound to it. */
export type SandboxBridgeOutputs = {
  /** The row's key: the bridge is `brg-<key>-<label>`. */
  key: string
  /** The row's token: the Portal's underlying. */
  token: string
  portal: string
  l2Token: string
  deployedAtBlock?: string
  depositSubsidy: string
  withdrawalSubsidy: string
  proverSubsidy: string
  plainWithdrawalExecutor: string
  /** The Portal's second executor and the subsidy that relays its withdrawals: the fee token's bridge has them. */
  stablecoinWithdrawalExecutor?: string
  stablecoinWithdrawalSubsidy?: string
}

/** Contracts that serve bridges beside their Portals, as oxide's deployment entry lists them. */
export type SandboxFeature = {
  project: string
  /** Role → the key of the bridge the contracts bind. */
  bridges: Record<string, string>
  contracts: Record<string, string>
  /** Values the feature's contracts were deployed with, such as a migration's `sourcePortal`. */
  variables?: Record<string, string>
}

/** The sUSDS bridge and the Sky feature of a deployment's outputs, as core's holdings reader takes them. */
export function skyOutputs(sky: {
  /** The fee token's row key. */
  daiRow: string
  /** The sUSDS bridge. */
  bridge: SandboxBridgeOutputs
  skyWithdrawalExecutor: string
  skyEscrowFactory: string
  variables?: Record<string, string>
}): { bridges: SandboxBridgeOutputs[]; features: Record<string, SandboxFeature> } {
  return {
    bridges: [sky.bridge],
    features: {
      sky: {
        project: SKY_PROJECT,
        bridges: { [SKY_ROLES.held]: sky.bridge.key, [SKY_ROLES.base]: sky.daiRow },
        contracts: {
          skyWithdrawalExecutor: sky.skyWithdrawalExecutor,
          skyEscrowFactory: sky.skyEscrowFactory,
        },
        variables: sky.variables,
      },
    },
  }
}

/** A deployment's contracts. The top-level bridge fields are the fee token's bridge. */
export type OxideSandboxOutputs = {
  /** The fee token's row key. */
  bridgeKey: string
  token: string
  registry: string
  accountMetadataRegistry: string
  accountFactory: string
  paymaster: string
  /** The SIPA factory of each intent. Each pins `forwardingTable`. */
  depositSIPAFactory: string
  registrationSIPAFactory: string
  addPasskeySIPAFactory: string
  /** Predicts deposit SIPAs on `depositSIPAFactory`. */
  sipaResolver: string
  resolverProofVerifier: string
  zkTranscriptLib?: string
  certManager?: string
  nitroValidator?: string
  frozenNotesRefundVerifier?: string
  frozenDepositsRefundVerifier?: string
  unprocessedDepositRefundVerifier?: string
  portal: string
  /** The table the SIPA factories pin, and the token registrations settle in. */
  forwardingTable: string
  feeToken: string
  /** The implementation each factory clones. */
  depositSIPAImplementation?: string
  registrationSIPAImplementation?: string
  addPasskeySIPAImplementation?: string
  depositSubsidy: string
  withdrawalSubsidy: string
  proverSubsidy: string
  plainWithdrawalExecutor: string
  stablecoinWithdrawalExecutor?: string
  stablecoinWithdrawalSubsidy?: string
  operationExecutor: string
  registrationController?: string
  namePortal?: string
  swapEscrowFactoryV2?: string
  l2Token: string
  l2Broadcaster: string
  rollupVersion: string
  /** The other rows' bridges. */
  bridges?: SandboxBridgeOutputs[]
  /** By feature key: the feature is `fea-<key>-<label>`. */
  features?: Record<string, SandboxFeature>
}

interface SandboxDeploymentMeta {
  label?: string
  /** The block the deployment started at: every bridge that names no later one starts here. */
  deployedAtBlock: string
  enclaveUrl: string
  pcr0: string
  chainId: string
  gitSha?: string
  entryPoint: string
  ensDomain: string
  ensNode: string
  resolverGatewayUrl: string
  /** The resolver operator's record owner. */
  resolverOperator: string
  accountServiceUrl: string
  fpcBeneficiary: string
  fpcBeneficiarySalt: string
  frozenNotesRefundVkSha256?: string
  frozenDepositsRefundVkSha256?: string
  unprocessedDepositRefundVkSha256?: string
}

function bareHex(value: string | undefined, width: number): string {
  const hex = (value ?? "").toLowerCase().replace(/^0x/, "")
  return new RegExp(`^[0-9a-f]{${width}}$`).test(hex) ? hex : "0".repeat(width)
}

const optional = (key: string, value: string | undefined): Record<string, string> =>
  value ? { [key]: value } : {}

const isZero = (value: unknown): boolean => typeof value !== "string" || /^(0x)?0*$/i.test(value)

type BridgeContract =
  | "depositSubsidy"
  | "withdrawalSubsidy"
  | "proverSubsidy"
  | "plainWithdrawalExecutor"
  | "stablecoinWithdrawalExecutor"
  | "stablecoinWithdrawalSubsidy"

function requireContract(bridge: SandboxBridgeOutputs, key: BridgeContract): string {
  const address = bridge[key]
  if (address === undefined || isZero(address)) {
    throw new Error(
      `sandbox deployment ${bridge.portal} has no ${key} — the relayer refuses a zero address`,
    )
  }
  return address
}

/** A bridge's stablecoin withdrawal executor and subsidy, which come as a pair. */
function stablecoinContracts(bridge: SandboxBridgeOutputs): Record<string, string> {
  if (
    bridge.stablecoinWithdrawalExecutor === undefined &&
    bridge.stablecoinWithdrawalSubsidy === undefined
  ) {
    return {}
  }
  return {
    stablecoinWithdrawalExecutor: requireContract(bridge, "stablecoinWithdrawalExecutor"),
    stablecoinWithdrawalSubsidy: requireContract(bridge, "stablecoinWithdrawalSubsidy"),
  }
}

const bridgeId = (key: string, label: string): string => `brg-${key}-${label}`

const feeTokenBridgeOf = (outputs: OxideSandboxOutputs): SandboxBridgeOutputs => ({
  key: outputs.bridgeKey,
  token: outputs.token,
  portal: outputs.portal,
  l2Token: outputs.l2Token,
  depositSubsidy: outputs.depositSubsidy,
  withdrawalSubsidy: outputs.withdrawalSubsidy,
  proverSubsidy: outputs.proverSubsidy,
  plainWithdrawalExecutor: outputs.plainWithdrawalExecutor,
  stablecoinWithdrawalExecutor: outputs.stablecoinWithdrawalExecutor,
  stablecoinWithdrawalSubsidy: outputs.stablecoinWithdrawalSubsidy,
})

/** Every bridge of the deployment, the fee token's last. */
export const deploymentBridges = (outputs: OxideSandboxOutputs): SandboxBridgeOutputs[] => [
  ...(outputs.bridges ?? []),
  feeTokenBridgeOf(outputs),
]

/**
 * The deployment's entries, one per bridge. The fee token's bridge is last, so a reader that takes the newest entry
 * finds the bridge that registrations settle in.
 */
export function sandboxDeployment(
  outputs: OxideSandboxOutputs,
  meta: SandboxDeploymentMeta,
): SandboxDeployment[] {
  const now = new Date().toISOString()
  const gitSha = (meta.gitSha ?? "").toLowerCase()
  const label = meta.label ?? SANDBOX_LABEL
  const bridges = deploymentBridges(outputs)
  const keys = new Set(bridges.map((bridge) => bridge.key))
  if (keys.size !== bridges.length) {
    throw new Error(`sandbox deployment ${label} lists a forwarding-table row twice`)
  }
  for (const [key, feature] of Object.entries(outputs.features ?? {})) {
    const unknown = Object.values(feature.bridges).find((row) => !keys.has(row))
    if (unknown) throw new Error(`feature ${key} binds ${unknown}, which is no bridge of ${label}`)
  }
  const shared = {
    label,
    deployedAt: now,
    updatedAt: now,
    gitSha: FULL_SHA.test(gitSha) ? gitSha : "0".repeat(40),
    rollupVersion: outputs.rollupVersion,
    chainId: meta.chainId,
    // The deployed factories recover through accounts; after a roll the relayer keeps serving a
    // retired entry only when it names the L1-operation protocol.
    sipaRecoveryProtocol: "account",
    withdrawalProtocol: "l1-operation",
    ...optional("depositSIPAImplementation", outputs.depositSIPAImplementation),
    ...optional("registrationSIPAImplementation", outputs.registrationSIPAImplementation),
    ...optional("addPasskeySIPAImplementation", outputs.addPasskeySIPAImplementation),
    l2Broadcaster: outputs.l2Broadcaster,
    enclaveUrl: meta.enclaveUrl,
    pcr0: bareHex(meta.pcr0, 96),
    operationExecutor: outputs.operationExecutor,
    ...optional("swapEscrowFactoryV2", outputs.swapEscrowFactoryV2),
    ...(outputs.features
      ? {
          features: Object.fromEntries(
            Object.entries(outputs.features).map(([key, feature]) => [
              `fea-${key}-${label}`,
              {
                project: feature.project,
                bridges: Object.fromEntries(
                  Object.entries(feature.bridges).map(([role, key]) => [
                    role,
                    bridgeId(key, label),
                  ]),
                ),
                contracts: feature.contracts,
                ...(feature.variables ? { variables: feature.variables } : {}),
              },
            ]),
          ),
        }
      : {}),
    forwardingTable: outputs.forwardingTable,
    feeToken: outputs.feeToken,
    nameRegistry: outputs.registry,
    accountMetadataRegistry: outputs.accountMetadataRegistry,
    ...optional("registrationController", outputs.registrationController),
    namePortal: outputs.namePortal ?? ZERO_L1,
    depositSIPAFactory: outputs.depositSIPAFactory,
    registrationSIPAFactory: outputs.registrationSIPAFactory,
    addPasskeySIPAFactory: outputs.addPasskeySIPAFactory,
    sipaResolver: outputs.sipaResolver,
    resolverProofVerifier: outputs.resolverProofVerifier,
    zkTranscriptLib: outputs.zkTranscriptLib ?? ZERO_L1,
    certManager: outputs.certManager ?? ZERO_L1,
    nitroValidator: outputs.nitroValidator ?? ZERO_L1,
    accountFactory: outputs.accountFactory,
    entryPoint: meta.entryPoint,
    paymaster: outputs.paymaster,
    ensDomain: meta.ensDomain,
    ensNode: meta.ensNode,
    resolverGatewayUrl: meta.resolverGatewayUrl,
    resolverOperator: meta.resolverOperator,
    accountServiceUrl: meta.accountServiceUrl,
  }
  return bridges.map((bridge) => ({
    portal: bridge.portal,
    ...shared,
    bridgeId: bridgeId(bridge.key, label),
    deployedAtBlock: bridge.deployedAtBlock ?? meta.deployedAtBlock,
    token: bridge.token,
    underlying: bridge.token,
    l2Token: bridge.l2Token,
    frozenNotesRefundVerifier: outputs.frozenNotesRefundVerifier ?? ZERO_L1,
    frozenDepositsRefundVerifier: outputs.frozenDepositsRefundVerifier ?? ZERO_L1,
    unprocessedDepositRefundVerifier: outputs.unprocessedDepositRefundVerifier ?? ZERO_L1,
    frozenNotesRefundVkSha256: bareHex(meta.frozenNotesRefundVkSha256, 64),
    frozenDepositsRefundVkSha256: bareHex(meta.frozenDepositsRefundVkSha256, 64),
    unprocessedDepositRefundVkSha256: bareHex(meta.unprocessedDepositRefundVkSha256, 64),
    depositSubsidy: requireContract(bridge, "depositSubsidy"),
    withdrawalSubsidy: requireContract(bridge, "withdrawalSubsidy"),
    proverSubsidy: requireContract(bridge, "proverSubsidy"),
    plainWithdrawalExecutor: requireContract(bridge, "plainWithdrawalExecutor"),
    ...stablecoinContracts(bridge),
    // The relayer's manifest reader requires the key; the sandbox runs no FPCFunder.
    fpcFunder: ZERO_L1,
    fpcBeneficiary: meta.fpcBeneficiary,
    fpcBeneficiarySalt: meta.fpcBeneficiarySalt,
  }))
}

export function sandboxManifest(deployments: SandboxDeployment[]): SandboxManifest {
  return { schemaVersion: "4", deployments }
}

const sameAddress = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

const MUTABLE_FIELDS = new Set([
  "gitSha",
  "deployedAt",
  "updatedAt",
  "enclaveUrl",
  "pcr0",
  "resolverGatewayUrl",
  "resolverOperator",
  "accountServiceUrl",
  "relayerAddress",
  "firstProverProofSubmitter",
])
const SENTINEL_FIELDS = new Set(["namePortal", "zkTranscriptLib", "ensDomain", "ensNode"])

function assertFrozenFields(previous: SandboxDeployment, next: SandboxDeployment): void {
  for (const key of Object.keys(previous)) {
    if (MUTABLE_FIELDS.has(key) || same(previous[key], next[key])) continue
    if (SENTINEL_FIELDS.has(key) && isZero(previous[key])) continue
    throw new Error(
      `sandbox deployment ${next.portal} republish moves frozen field ${key} ` +
        `(${JSON.stringify(previous[key])} → ${JSON.stringify(next[key])})`,
    )
  }
}

/** Whether two entries are bridges of one deployment. */
const sameDeployment = (a: SandboxDeployment, b: SandboxDeployment): boolean =>
  sharedFields(a).every(([key, value]) => MUTABLE_FIELDS.has(key) || same(value, b[key]))

/**
 * The manifest with `entry` replacing the entry of its portal in place, or appended. The other bridges of its label
 * take its deployment fields, keeping the deployment's first `deployedAt`.
 */
export function upsertDeployment(
  manifest: SandboxManifest,
  entry: SandboxDeployment,
): SandboxManifest {
  const others = manifest.deployments.filter((d) => !sameAddress(d.portal, entry.portal))
  // A label is one deployment, with one bridge per token.
  const sameLabel = others.find(
    (d) =>
      d.label === entry.label &&
      (!sameDeployment(d, entry) || sameAddress(String(d.token), String(entry.token))),
  )
  if (sameLabel) {
    throw new Error(
      `sandbox deployment ${entry.portal} takes label ${String(entry.label)} from ${
        sameLabel.portal
      }`,
    )
  }
  const previous = manifest.deployments.find((d) => sameAddress(d.portal, entry.portal))
  if (previous) assertFrozenFields(previous, entry)
  const deployedAt = (previous ?? others.find((d) => d.label === entry.label))?.deployedAt
  const placed = deployedAt === undefined ? entry : { ...entry, deployedAt }
  const shared = Object.fromEntries(sharedFields(placed))
  const deployments = previous
    ? manifest.deployments.map((d) => (d === previous ? placed : d))
    : [...others, placed]
  return sandboxManifest(
    deployments.map((d) =>
      d !== placed && d.label === entry.label
        ? ({ ...shared, ...bridgeFields(d) } as SandboxDeployment)
        : d,
    ),
  )
}

/**
 * The manifest with `feature` (its bridges are bridge ids, as an entry lists them) as feature `id` of deployment `label`, on every bridge of the label. The label's other
 * features stay. `replaces` picks the label's features that `id` replaces, so a feature can move to a new id.
 */
export function withDeploymentFeature(
  manifest: SandboxManifest,
  label: string,
  id: string,
  feature: SandboxFeature,
  replaces: (id: string, feature: SandboxFeature) => boolean = () => false,
): SandboxManifest {
  const entries = manifest.deployments.filter((d) => d.label === label)
  if (entries.length === 0) throw new Error(`sandbox manifest has no deployment ${label}`)
  const bridgeIds = new Set(entries.map((d) => d.bridgeId))
  const unknown = Object.values(feature.bridges).find((bridge) => !bridgeIds.has(bridge))
  if (unknown) throw new Error(`feature ${id} binds ${unknown}, which is no bridge of ${label}`)
  const current = (entries[0]!.features ?? {}) as Record<string, SandboxFeature>
  const features = {
    ...Object.fromEntries(
      Object.entries(current).filter(([key, value]) => key !== id && !replaces(key, value)),
    ),
    [id]: feature,
  }
  return sandboxManifest(
    manifest.deployments.map((d) => (d.label === label ? { ...d, features } : d)),
  )
}

export function nextSandboxLabel(manifest: SandboxManifest): string {
  const taken = new Set(manifest.deployments.map((d) => d.label))
  if (!taken.has(SANDBOX_LABEL)) return SANDBOX_LABEL
  let n = taken.size
  while (taken.has(`${SANDBOX_LABEL}-${n}`)) n += 1
  return `${SANDBOX_LABEL}-${n}`
}

/**
 * A manifest for the oxide reader. A schema 4 document — the sandbox's own, whose bridges share a label — reads as the
 * schema 5 document it serves.
 */
export function readable(manifest: unknown): unknown {
  const doc = manifest as Partial<SandboxManifest>
  return doc?.schemaVersion === "4" && Array.isArray(doc.deployments)
    ? sandboxManifestDocument(doc as SandboxManifest)
    : manifest
}

/** The fee token's bridge of the newest deployment, where registrations settle; else its last bridge. */
export function newestPortal(manifest: unknown): string {
  const newest = oxideManifestGroups(readable(manifest)).at(-1) ?? []
  const feeBridge = newest.find(
    (entry) =>
      typeof entry.feeToken === "string" &&
      sameAddress(bridgeUnderlying(entry as Pick<OxideEnvTuple, "token">), entry.feeToken),
  )
  const portal = (feeBridge ?? newest.at(-1))?.portal
  if (typeof portal !== "string") throw new Error("sandbox manifest has no deployments")
  return portal
}

export function readSandboxManifest(path: string): SandboxManifest {
  const resolved = resolve(path)
  if (!existsSync(resolved)) {
    throw new Error(
      `sandbox manifest not found at ${resolved} — run the sandbox oxide deploy first`,
    )
  }
  const doc: unknown = JSON.parse(readFileSync(resolved, "utf8"))
  return sandboxManifest(oxideManifestEntries(doc) as SandboxDeployment[])
}

export function sandboxTuple(manifest: unknown, portal: string): OxideEnvTuple {
  return extractPinnedOxideEnvTuple(readable(manifest), { portal }).tuple
}

export function sandboxPortal(
  env: NodeJS.ProcessEnv = process.env,
  relayerEnvPath: string = RELAYER_ENV_PATH,
): string {
  const portal =
    env.OXIDE_PORTAL ||
    (existsSync(relayerEnvPath)
      ? dotenv.parse(readFileSync(relayerEnvPath, "utf8")).OXIDE_PORTAL
      : undefined)
  if (!portal || !L1_ADDRESS.test(portal)) {
    throw new Error(
      `no sandbox portal pin: set OXIDE_PORTAL (the sandbox oxide deploy writes it to ${relayerEnvPath})`,
    )
  }
  return portal
}
