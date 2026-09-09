import { existsSync, readFileSync } from "fs"
import { dirname, resolve } from "path"
import { fileURLToPath } from "url"
import dotenv from "dotenv"
import { CURRENT_INTERFACE_IDS, OXIDE_TUPLE_FAMILIES } from "@obsidion/core/constants"
import { extractPinnedOxideEnvTuple } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

const SANDBOX_LABEL = "sandbox"
const HERE = dirname(fileURLToPath(import.meta.url))
const RELAYER_ENV_PATH = resolve(HERE, "../oxide-relayer/.env.sandbox")
const ZERO_L1 = "0x" + "0".repeat(40)
const FULL_SHA = /^[0-9a-f]{40}$/
const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/

type SandboxDeployment = Record<string, unknown> & { portal: string }

interface SandboxManifest {
  schemaVersion: "4"
  deployments: SandboxDeployment[]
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
  pool: string
  /** The blessed implementations this generation's SIPA addresses commit to. A consumer derives
   *  against these, never against a live factory read. */
  depositSIPAImplementation?: string
  registrationSIPAImplementation?: string
  subsidyManager: string
  withdrawalSubsidyManager: string
  operationExecutor: string
  fpcFunder: string
  registrationController?: string
  namePortal?: string
  swapEscrowFactory?: string
  l2Token: string
  l2SipaBroadcaster: string
  /** Deployed classes, when the deploy saw the instances; absent on an env-described stack. */
  l2TokenClassId?: string
  l2SipaBroadcasterClassId?: string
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

function requireManager(
  outputs: OxideSandboxOutputs,
  key: "subsidyManager" | "withdrawalSubsidyManager",
): string {
  if (isZero(outputs[key])) {
    throw new Error(
      `sandbox deployment ${outputs.portal} has no ${key} — the relayer refuses a zero manager`,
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
    pool: outputs.pool,
    ...(outputs.depositSIPAImplementation
      ? { depositSIPAImplementation: outputs.depositSIPAImplementation }
      : {}),
    ...(outputs.registrationSIPAImplementation
      ? { registrationSIPAImplementation: outputs.registrationSIPAImplementation }
      : {}),
    l2Token: outputs.l2Token,
    l2SipaBroadcaster: outputs.l2SipaBroadcaster,
    ...(outputs.l2TokenClassId && outputs.l2SipaBroadcasterClassId
      ? {
          contracts: {
            l2Token: {
              classId: outputs.l2TokenClassId,
              interfaceId: CURRENT_INTERFACE_IDS[OXIDE_TUPLE_FAMILIES.l2Token],
            },
            l2SipaBroadcaster: {
              classId: outputs.l2SipaBroadcasterClassId,
              interfaceId: CURRENT_INTERFACE_IDS[OXIDE_TUPLE_FAMILIES.l2SipaBroadcaster],
            },
          },
        }
      : {}),
    enclaveUrl: meta.enclaveUrl,
    pcr0: bareHex(meta.pcr0, 96),
    frozenNotesRefundVerifier: outputs.frozenNotesRefundVerifier ?? ZERO_L1,
    frozenDepositRefundVerifier: outputs.frozenDepositRefundVerifier ?? ZERO_L1,
    unprocessedDepositRefundVerifier: outputs.unprocessedDepositRefundVerifier ?? ZERO_L1,
    frozenNotesRefundVkSha256: bareHex(meta.frozenNotesRefundVkSha256, 64),
    frozenDepositRefundVkSha256: bareHex(meta.frozenDepositRefundVkSha256, 64),
    unprocessedDepositRefundVkSha256: bareHex(meta.unprocessedDepositRefundVkSha256, 64),
    depositSubsidyManager: requireManager(outputs, "subsidyManager"),
    withdrawalSubsidyManager: requireManager(outputs, "withdrawalSubsidyManager"),
    operationExecutor: outputs.operationExecutor,
    fpcFunder: outputs.fpcFunder,
    fpcBeneficiary: meta.fpcBeneficiary,
    fpcBeneficiarySalt: meta.fpcBeneficiarySalt,
    ...optional("swapEscrowFactory", outputs.swapEscrowFactory),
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

const samePortal = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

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
  const last = (manifest as SandboxManifest | undefined)?.deployments?.at(-1)?.portal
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
  const doc = JSON.parse(readFileSync(resolved, "utf8")) as Partial<SandboxManifest>
  if (doc?.schemaVersion !== "4" || !Array.isArray(doc.deployments)) {
    throw new Error(`sandbox manifest at ${resolved} is not a schema 4 document`)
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
