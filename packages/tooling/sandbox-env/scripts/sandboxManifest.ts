import { existsSync, readFileSync } from "fs"
import { resolve } from "path"
import dotenv from "dotenv"
import { extractPinnedOxideEnvTuple, oxideManifestEntries } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { RELAYER_ENV_PATH } from "./sandboxPaths.js"

const SANDBOX_LABEL = "sandbox"
const ZERO_L1 = "0x" + "0".repeat(40)
const FULL_SHA = /^[0-9a-f]{40}$/
const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/

type SandboxDeployment = Record<string, unknown> & { portal: string }

/** The sandbox edits one entry per portal, a schema 4 document; it serves {@link sandboxManifestDocument}. */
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
  "firstProverProofSubmitter",
  "frozenNotesRefundVerifier",
  "frozenDepositRefundVerifier",
  "unprocessedDepositRefundVerifier",
  "frozenNotesRefundVkSha256",
  "frozenDepositRefundVkSha256",
  "unprocessedDepositRefundVkSha256",
  "depositSubsidy",
])

/** The manifest the sandbox serves: schema 5, one bridge per deployment. */
export function sandboxManifestDocument(manifest: SandboxManifest): {
  schemaVersion: "5"
  deployments: Record<string, unknown>[]
} {
  return {
    schemaVersion: "5",
    deployments: manifest.deployments.map((entry) => {
      const fields = Object.entries(entry)
      return {
        ...Object.fromEntries(fields.filter(([key]) => !BRIDGE_FIELDS.has(key))),
        bridges: [Object.fromEntries(fields.filter(([key]) => BRIDGE_FIELDS.has(key)))],
      }
    }),
  }
}

export type OxideSandboxOutputs = {
  token: string
  registry: string
  accountMetadataRegistry: string
  accountFactory: string
  paymaster: string
  sipaFactory: string
  sipaResolver: string
  resolverProofVerifier: string
  zkTranscriptLib?: string
  certManager?: string
  nitroValidator?: string
  frozenNotesRefundVerifier?: string
  frozenDepositRefundVerifier?: string
  unprocessedDepositRefundVerifier?: string
  portal: string
  /** The table every SIPA of this generation commits to, and the token registrations settle in. */
  forwardingTable: string
  feeToken: string
  /** The blessed implementations this generation's SIPA addresses commit to. A consumer derives
   *  against these, never against a live factory read. */
  depositSIPAImplementation?: string
  registrationSIPAImplementation?: string
  updateMetadataSIPAImplementation?: string
  depositSubsidy: string
  withdrawalSubsidy: string
  proverSubsidy: string
  plainWithdrawalExecutor: string
  operationExecutor: string
  registrationController?: string
  namePortal?: string
  swapEscrowFactoryV2?: string
  l2Token: string
  l2Broadcaster: string
  rollupVersion: string
}

interface SandboxDeploymentMeta {
  label?: string
  enclaveUrl: string
  pcr0: string
  chainId: string
  gitSha?: string
  entryPoint: string
  ensDomain: string
  ensNode: string
  resolverGatewayUrl: string
  accountServiceUrl: string
  fpcBeneficiary: string
  fpcBeneficiarySalt: string
  frozenNotesRefundVkSha256?: string
  frozenDepositRefundVkSha256?: string
  unprocessedDepositRefundVkSha256?: string
}

function bareHex(value: string | undefined, width: number): string {
  const hex = (value ?? "").toLowerCase().replace(/^0x/, "")
  return new RegExp(`^[0-9a-f]{${width}}$`).test(hex) ? hex : "0".repeat(width)
}

const optional = (key: string, value: string | undefined): Record<string, string> =>
  value ? { [key]: value } : {}

const isZero = (value: unknown): boolean => typeof value !== "string" || /^(0x)?0*$/i.test(value)

function requireContract(
  outputs: OxideSandboxOutputs,
  key: "depositSubsidy" | "withdrawalSubsidy" | "proverSubsidy" | "plainWithdrawalExecutor",
): string {
  if (isZero(outputs[key])) {
    throw new Error(
      `sandbox deployment ${outputs.portal} has no ${key} — the relayer refuses a zero address`,
    )
  }
  return outputs[key]
}

export function sandboxDeployment(
  outputs: OxideSandboxOutputs,
  meta: SandboxDeploymentMeta,
): SandboxDeployment {
  const now = new Date().toISOString()
  const gitSha = (meta.gitSha ?? "").toLowerCase()
  return {
    portal: outputs.portal,
    label: meta.label ?? SANDBOX_LABEL,
    deployedAt: now,
    updatedAt: now,
    gitSha: FULL_SHA.test(gitSha) ? gitSha : "0".repeat(40),
    rollupVersion: outputs.rollupVersion,
    chainId: meta.chainId,
    // The deployed factory recovers through accounts; after a roll the relayer keeps serving a
    // retired entry only when it names the L1-operation protocol.
    sipaRecoveryProtocol: "account",
    withdrawalProtocol: "l1-operation",
    ...(outputs.depositSIPAImplementation
      ? { depositSIPAImplementation: outputs.depositSIPAImplementation }
      : {}),
    ...(outputs.registrationSIPAImplementation
      ? { registrationSIPAImplementation: outputs.registrationSIPAImplementation }
      : {}),
    ...(outputs.updateMetadataSIPAImplementation
      ? { updateMetadataSIPAImplementation: outputs.updateMetadataSIPAImplementation }
      : {}),
    l2Token: outputs.l2Token,
    l2Broadcaster: outputs.l2Broadcaster,
    enclaveUrl: meta.enclaveUrl,
    pcr0: bareHex(meta.pcr0, 96),
    frozenNotesRefundVerifier: outputs.frozenNotesRefundVerifier ?? ZERO_L1,
    frozenDepositRefundVerifier: outputs.frozenDepositRefundVerifier ?? ZERO_L1,
    unprocessedDepositRefundVerifier: outputs.unprocessedDepositRefundVerifier ?? ZERO_L1,
    frozenNotesRefundVkSha256: bareHex(meta.frozenNotesRefundVkSha256, 64),
    frozenDepositRefundVkSha256: bareHex(meta.frozenDepositRefundVkSha256, 64),
    unprocessedDepositRefundVkSha256: bareHex(meta.unprocessedDepositRefundVkSha256, 64),
    depositSubsidy: requireContract(outputs, "depositSubsidy"),
    withdrawalSubsidy: requireContract(outputs, "withdrawalSubsidy"),
    proverSubsidy: requireContract(outputs, "proverSubsidy"),
    plainWithdrawalExecutor: requireContract(outputs, "plainWithdrawalExecutor"),
    operationExecutor: outputs.operationExecutor,
    // The relayer's manifest reader requires the key; the sandbox runs no FPCFunder.
    fpcFunder: ZERO_L1,
    fpcBeneficiary: meta.fpcBeneficiary,
    fpcBeneficiarySalt: meta.fpcBeneficiarySalt,
    ...optional("swapEscrowFactoryV2", outputs.swapEscrowFactoryV2),
    forwardingTable: outputs.forwardingTable,
    feeToken: outputs.feeToken,
    nameRegistry: outputs.registry,
    accountMetadataRegistry: outputs.accountMetadataRegistry,
    ...optional("registrationController", outputs.registrationController),
    namePortal: outputs.namePortal ?? ZERO_L1,
    sipaFactory: outputs.sipaFactory,
    sipaResolver: outputs.sipaResolver,
    token: outputs.token,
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
    accountServiceUrl: meta.accountServiceUrl,
  }
}

export function sandboxManifest(deployments: SandboxDeployment[]): SandboxManifest {
  return { schemaVersion: "4", deployments }
}

export const SKY_LABEL = "sky"

export type SkySandboxOutputs = {
  portal: string
  /** sUSDS, which the portal holds. */
  underlying: string
  deployedAtBlock: string
  l2Token: string
  l2Broadcaster: string
  /** The SkyWithdrawalExecutor, which redeems a withdrawal's shares to DAI. */
  plainWithdrawalExecutor: string
  withdrawalSubsidy: string
  proverSubsidy: string
  skyEscrowFactory: string
}

/**
 * Sky savings' entry, laid out as staging's: it shares the DAI entry's chain, enclave image, verifiers and operation
 * executor, and its `token` is the environment's DAI while its portal holds sUSDS.
 */
export function skyDeployment(
  dai: SandboxDeployment,
  sky: SkySandboxOutputs,
  enclaveUrl: string,
): SandboxDeployment {
  const now = new Date().toISOString()
  const shared = [
    "gitSha",
    "rollupVersion",
    "chainId",
    "token",
    "pcr0",
    "certManager",
    "nitroValidator",
    "frozenNotesRefundVerifier",
    "frozenDepositRefundVerifier",
    "unprocessedDepositRefundVerifier",
    "frozenNotesRefundVkSha256",
    "frozenDepositRefundVkSha256",
    "unprocessedDepositRefundVkSha256",
    "operationExecutor",
    "fpcFunder",
    "fpcBeneficiary",
    "fpcBeneficiarySalt",
  ]
  return {
    ...Object.fromEntries(shared.map((key) => [key, dai[key]])),
    portal: sky.portal,
    label: SKY_LABEL,
    deployedAt: now,
    updatedAt: now,
    deployedAtBlock: sky.deployedAtBlock,
    withdrawalProtocol: "l1-operation",
    underlying: sky.underlying,
    l2Token: sky.l2Token,
    l2Broadcaster: sky.l2Broadcaster,
    enclaveUrl,
    plainWithdrawalExecutor: sky.plainWithdrawalExecutor,
    withdrawalSubsidy: sky.withdrawalSubsidy,
    proverSubsidy: sky.proverSubsidy,
  }
}

/**
 * The manifest with `sky` replacing any earlier Sky entry and the escrow factory on the DAI entry, as staging names it.
 * Sky goes first, so DAI's stays the newest entry.
 */
export function withSkyDeployment(
  manifest: SandboxManifest,
  daiPortal: string,
  sky: SandboxDeployment,
  skyEscrowFactory: string,
): SandboxManifest {
  if (!manifest.deployments.some((d) => samePortal(d.portal, daiPortal))) {
    throw new Error(`sandbox manifest has no deployment ${daiPortal} to add Sky savings beside`)
  }
  const rest = manifest.deployments
    .filter((d) => d.label !== SKY_LABEL && !samePortal(d.portal, sky.portal))
    .map((d) => (samePortal(d.portal, daiPortal) ? { ...d, skyEscrowFactory } : d))
  return sandboxManifest([sky, ...rest])
}

const samePortal = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/**
 * The Sky entry a sandbox can keep: its escrow factory and subsidy are wired to one DAI portal, so only while the
 * current DAI entry still names that factory. A rolled DAI portal needs Sky rebuilt.
 */
export function reusableSky(
  manifest: SandboxManifest,
  daiPortal: string,
): SandboxDeployment | undefined {
  const dai = manifest.deployments.find((d) => samePortal(d.portal, daiPortal))
  return dai?.skyEscrowFactory ? manifest.deployments.find((d) => d.label === SKY_LABEL) : undefined
}

const MUTABLE_FIELDS = new Set([
  "gitSha",
  "deployedAt",
  "updatedAt",
  "enclaveUrl",
  "pcr0",
  "resolverGatewayUrl",
  "accountServiceUrl",
  "relayerAddress",
  "firstProverProofSubmitter",
])
const SENTINEL_FIELDS = new Set(["namePortal", "zkTranscriptLib", "ensDomain", "ensNode"])

function assertFrozenFields(previous: SandboxDeployment, next: SandboxDeployment): void {
  for (const key of Object.keys(previous)) {
    if (MUTABLE_FIELDS.has(key) || previous[key] === next[key]) continue
    if (SENTINEL_FIELDS.has(key) && isZero(previous[key])) continue
    throw new Error(
      `sandbox deployment ${next.portal} republish moves frozen field ${key} ` +
        `(${JSON.stringify(previous[key])} → ${JSON.stringify(next[key])})`,
    )
  }
}

export function upsertDeployment(
  manifest: SandboxManifest,
  entry: SandboxDeployment,
): SandboxManifest {
  const others = manifest.deployments.filter((d) => !samePortal(d.portal, entry.portal))
  const sameLabel = others.find((d) => d.label === entry.label)
  if (sameLabel) {
    throw new Error(
      `sandbox deployment ${entry.portal} takes label ${String(entry.label)} from ${
        sameLabel.portal
      }`,
    )
  }
  const previous = manifest.deployments.find((d) => samePortal(d.portal, entry.portal))
  if (!previous) return sandboxManifest([...others, entry])
  assertFrozenFields(previous, entry)
  return sandboxManifest([...others, { ...entry, deployedAt: previous.deployedAt }])
}

export function nextSandboxLabel(manifest: SandboxManifest): string {
  const taken = new Set(manifest.deployments.map((d) => d.label))
  if (!taken.has(SANDBOX_LABEL)) return SANDBOX_LABEL
  let n = manifest.deployments.length
  while (taken.has(`${SANDBOX_LABEL}-${n}`)) n += 1
  return `${SANDBOX_LABEL}-${n}`
}

export function newestPortal(manifest: unknown): string {
  const last = oxideManifestEntries(manifest).at(-1)?.portal
  if (typeof last !== "string") throw new Error("sandbox manifest has no deployments")
  return last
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
