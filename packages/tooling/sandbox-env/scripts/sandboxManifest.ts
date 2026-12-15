import { existsSync, readFileSync } from "fs"
import { resolve } from "path"
import dotenv from "dotenv"
import {
  SKY_PROJECT,
  SKY_ROLES,
  bridgeUnderlying,
  extractPinnedOxideEnvTuple,
  oxideManifestGroups,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { RELAYER_ENV_PATH } from "./sandboxPaths.js"

const SANDBOX_LABEL = "sandbox"
const ZERO_L1 = "0x" + "0".repeat(40)
const FULL_SHA = /^[0-9a-f]{40}$/
const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/

/** One bridge of a deployment: the fields of the bridge alone. */
type SandboxBridgeEntry = Record<string, unknown> & { portal: string }

/** A schema 5 deployment: its own fields and its bridges. */
export type SandboxDeployment = Record<string, unknown> & {
  label: string
  bridges: SandboxBridgeEntry[]
}

/** The manifest the sandbox writes and serves, a schema 5 document. */
export interface SandboxManifest {
  schemaVersion: "5"
  deployments: SandboxDeployment[]
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

const deploymentFields = (deployment: SandboxDeployment): Record<string, unknown> => {
  const { bridges: _bridges, ...fields } = deployment
  return fields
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
  /** The bridge's FPC funder and first-prover gadget, where a root deployed them. */
  fpcFunder?: string
  firstProverProofSubmitter?: string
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
  depositSIPAFactory: string
  registrationSIPAFactory: string
  addPasskeySIPAFactory: string
  sipaResolver: string
  resolverProofVerifier: string
  zkTranscriptLib?: string
  certManager?: string
  nitroValidator?: string
  frozenNotesRefundVerifier?: string
  frozenDepositsRefundVerifier?: string
  unprocessedDepositRefundVerifier?: string
  portal: string
  /** The table every SIPA of this generation commits to, and the token registrations settle in. */
  forwardingTable: string
  feeToken: string
  /** The implementations this generation's factories deployed, which its SIPA addresses commit to. */
  depositSIPAImplementation?: string
  registrationSIPAImplementation?: string
  addPasskeySIPAImplementation?: string
  depositSubsidy: string
  withdrawalSubsidy: string
  proverSubsidy: string
  plainWithdrawalExecutor: string
  stablecoinWithdrawalExecutor?: string
  stablecoinWithdrawalSubsidy?: string
  fpcFunder?: string
  firstProverProofSubmitter?: string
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
  /** What a withdrawal's protocol fee pays: the manifest's `fees.jar`. */
  feeJar: string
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

/** The ID of the bridge on row `key` of the deployment `label`. */
export const bridgeId = (key: string, label: string): string => `brg-${key}-${label}`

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
  fpcFunder: outputs.fpcFunder,
  firstProverProofSubmitter: outputs.firstProverProofSubmitter,
})

/** Every bridge of the deployment, the fee token's last. */
export const deploymentBridges = (outputs: OxideSandboxOutputs): SandboxBridgeOutputs[] => [
  ...(outputs.bridges ?? []),
  feeTokenBridgeOf(outputs),
]

/**
 * The schema 5 deployment of the outputs: the deployment's fields, and one entry per bridge with the fields of that
 * bridge. The fee token's bridge is last, so a reader that takes the newest bridge finds the one registrations settle
 * in.
 */
export function sandboxDeployment(
  outputs: OxideSandboxOutputs,
  meta: SandboxDeploymentMeta,
): SandboxDeployment {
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
  return {
    label,
    deployedAt: now,
    updatedAt: now,
    gitSha: FULL_SHA.test(gitSha) ? gitSha : "0".repeat(40),
    rollupVersion: outputs.rollupVersion,
    chainId: meta.chainId,
    // The deployed factory recovers through accounts; after a roll the relayer keeps serving a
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
    fees: { jar: meta.feeJar },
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
    bridges: bridges.map((bridge) => ({
      portal: bridge.portal,
      key: bridge.key,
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
      ...optional("firstProverProofSubmitter", bridge.firstProverProofSubmitter),
      ...optional("fpcFunder", bridge.fpcFunder),
      fpcBeneficiary: meta.fpcBeneficiary,
      fpcBeneficiarySalt: meta.fpcBeneficiarySalt,
    })),
  }
}

export function sandboxManifest(deployments: SandboxDeployment[]): SandboxManifest {
  return { schemaVersion: "5", deployments }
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

function assertFrozenFields(
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
  what: string,
): void {
  for (const key of Object.keys(previous)) {
    if (MUTABLE_FIELDS.has(key) || same(previous[key], next[key])) continue
    if (SENTINEL_FIELDS.has(key) && isZero(previous[key])) continue
    throw new Error(
      `sandbox ${what} republish moves frozen field ${key} ` +
        `(${JSON.stringify(previous[key])} → ${JSON.stringify(next[key])})`,
    )
  }
}

const hasPortal = (deployment: SandboxDeployment, portal: string): boolean =>
  deployment.bridges.some((bridge) => sameAddress(bridge.portal, portal))

/**
 * The manifest with `deployment` replacing the deployment of its label in place, or appended. A republish keeps every
 * bridge, the deployment's first `deployedAt`, and every frozen field; a bridge belongs to one deployment.
 */
export function upsertDeployment(
  manifest: SandboxManifest,
  deployment: SandboxDeployment,
): SandboxManifest {
  const previous = manifest.deployments.find((d) => d.label === deployment.label)
  for (const bridge of deployment.bridges) {
    const owner = manifest.deployments.find((d) => d !== previous && hasPortal(d, bridge.portal))
    if (owner) {
      throw new Error(
        `sandbox deployment ${deployment.label} lists bridge ${bridge.portal} of deployment ${owner.label}`,
      )
    }
  }
  if (!previous) return sandboxManifest([...manifest.deployments, deployment])
  if (!previous.bridges.some((bridge) => hasPortal(deployment, bridge.portal))) {
    throw new Error(
      `sandbox deployment of ${deployment.bridges.at(-1)?.portal} takes label ${
        deployment.label
      } ` + `from the deployment of ${previous.bridges.at(-1)?.portal}`,
    )
  }
  for (const bridge of previous.bridges) {
    const next = deployment.bridges.find((b) => sameAddress(b.portal, bridge.portal))
    if (!next) {
      throw new Error(
        `sandbox deployment ${deployment.label} republish drops bridge ${bridge.portal}`,
      )
    }
    assertFrozenFields(bridge, next, `bridge ${next.portal}`)
  }
  assertFrozenFields(
    deploymentFields(previous),
    deploymentFields(deployment),
    `deployment ${deployment.label}`,
  )
  const placed = { ...deployment, deployedAt: previous.deployedAt }
  return sandboxManifest(manifest.deployments.map((d) => (d === previous ? placed : d)))
}

/**
 * The manifest with `feature` (its bridges are bridge ids, as a deployment lists them) as feature `id` of deployment
 * `label`. The label's other features stay. `replaces` picks the label's features that `id` replaces, so a feature can
 * move to a new id.
 */
export function withDeploymentFeature(
  manifest: SandboxManifest,
  label: string,
  id: string,
  feature: SandboxFeature,
  replaces: (id: string, feature: SandboxFeature) => boolean = () => false,
): SandboxManifest {
  const deployment = manifest.deployments.find((d) => d.label === label)
  if (!deployment) throw new Error(`sandbox manifest has no deployment ${label}`)
  const bridgeIds = new Set(deployment.bridges.map((bridge) => bridge.bridgeId))
  const unknown = Object.values(feature.bridges).find((bridge) => !bridgeIds.has(bridge))
  if (unknown) throw new Error(`feature ${id} binds ${unknown}, which is no bridge of ${label}`)
  const current = (deployment.features ?? {}) as Record<string, SandboxFeature>
  const features = {
    ...Object.fromEntries(
      Object.entries(current).filter(([key, value]) => key !== id && !replaces(key, value)),
    ),
    [id]: feature,
  }
  return sandboxManifest(
    manifest.deployments.map((d) => (d === deployment ? { ...d, features } : d)),
  )
}

export function nextSandboxLabel(manifest: SandboxManifest): string {
  const taken = new Set(manifest.deployments.map((d) => d.label))
  if (!taken.has(SANDBOX_LABEL)) return SANDBOX_LABEL
  let n = taken.size
  while (taken.has(`${SANDBOX_LABEL}-${n}`)) n += 1
  return `${SANDBOX_LABEL}-${n}`
}

/** The fee token's bridge of the newest deployment, where registrations settle; else its last bridge. */
export function newestPortal(manifest: unknown): string {
  const newest = oxideManifestGroups(manifest).at(-1) ?? []
  const feeBridge = newest.find(
    (entry) =>
      typeof entry.feeToken === "string" &&
      sameAddress(bridgeUnderlying(entry as Pick<OxideEnvTuple, "token">), entry.feeToken),
  )
  const portal = (feeBridge ?? newest.at(-1))?.portal
  if (typeof portal !== "string") throw new Error("sandbox manifest has no deployments")
  return portal
}

/** The sandbox manifest at `path`, a schema 5 document. */
export function readSandboxManifest(path: string): SandboxManifest {
  const resolved = resolve(path)
  if (!existsSync(resolved)) {
    throw new Error(
      `sandbox manifest not found at ${resolved} — run the sandbox oxide deploy first`,
    )
  }
  const doc: unknown = JSON.parse(readFileSync(resolved, "utf8"))
  oxideManifestGroups(doc)
  if ((doc as { schemaVersion?: unknown }).schemaVersion !== "5") {
    throw new Error(
      `sandbox manifest at ${resolved} is not schema 5 — run the sandbox oxide deploy again`,
    )
  }
  return doc as SandboxManifest
}

export function sandboxTuple(manifest: unknown, portal: string): OxideEnvTuple {
  return extractPinnedOxideEnvTuple(manifest, { portal }).tuple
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
