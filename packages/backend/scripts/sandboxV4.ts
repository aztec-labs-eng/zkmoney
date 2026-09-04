import { CLAIM_FPC_ADDRESS_PINS, Network } from "@obsidion/core/constants"
import { extractPinnedOxideEnvTuple } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { sharedRegistry } from "./sharedAddresses.js"

const SANDBOX_PROTOCOLS = { relayer: "0.1.0", resolver: "0.1.0" } as const

type Entry = Record<string, unknown>
interface SandboxV3 {
  schemaVersion?: string
  shared?: Record<string, unknown>
  versions?: Record<string, { current?: unknown; history?: unknown[] }>
}

const record = (value: unknown, what: string): Entry => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`sandbox manifest ${what} is not an object`)
  }
  return value as Entry
}

const FULL_SHA = /^[0-9a-f]{40}$/
const ZERO_ADDRESS = "0x" + "0".repeat(40)

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback

function bareHex(value: unknown, width: number): string {
  const hex = str(value).toLowerCase().replace(/^0x/, "")
  return new RegExp(`^[0-9a-f]{${width}}$`).test(hex) ? hex : "0".repeat(width)
}

export function manifestV4PathFor(manifestPath: string): string {
  return manifestPath.replace(/\.json$/, ".v4.json")
}

/** The v4 document for a sandbox v3 manifest: `history` then `current`, one entry per portal (a republished portal keeps its latest entry), entry schema 1. Every entry carries the sandbox stream key as its label. */
export function sandboxV4FromV3(
  v3: SandboxV3,
  version: string,
): { schemaVersion: "4"; deployments: Entry[] } {
  const shared = v3.shared ?? {}
  const block = v3.versions?.[version]
  if (!block?.current) throw new Error(`sandbox manifest has no versions.${version}.current`)
  const byPortal = new Map<string, Entry>()
  for (const entry of [
    ...(block.history ?? []).map((entry, i) => record(entry, `versions.${version}.history[${i}]`)),
    record(block.current, `versions.${version}.current`),
  ]) {
    const portal = str(entry.portal).toLowerCase()
    byPortal.delete(portal)
    byPortal.set(portal, entry)
  }
  const ordered = [...byPortal.values()]
  const fpc = CLAIM_FPC_ADDRESS_PINS[Network.SANDBOX]
  if (!fpc) throw new Error("CLAIM_FPC_ADDRESS_PINS has no sandbox entry")
  const registry = str(sharedRegistry(shared))
  const deployments = ordered.map((entry) => {
    const gitSha = str(entry.gitSha).toLowerCase()
    return {
      schemaVersion: "1",
      portal: str(entry.portal),
      label: version,
      deployedAt: str(entry.timestamp),
      updatedAt: str(entry.timestamp),
      gitSha: FULL_SHA.test(gitSha) ? gitSha : "0".repeat(40),
      rollupVersion: str(entry.rollupVersion),
      chainId: str(shared.chainId),
      protocols: SANDBOX_PROTOCOLS,
      pool: str(entry.pool),
      l2Token: str(entry.l2Token),
      l2SipaBroadcaster: str(entry.l2SipaBroadcaster),
      enclaveUrl: str(entry.enclaveUrl),
      pcr0: bareHex(entry.pcr0, 96),
      frozenNotesRefundVerifier: str(entry.frozenNotesRefundVerifier, ZERO_ADDRESS),
      frozenDepositRefundVerifier: str(entry.frozenDepositRefundVerifier, ZERO_ADDRESS),
      unprocessedDepositRefundVerifier: str(entry.unprocessedDepositRefundVerifier, ZERO_ADDRESS),
      frozenNotesRefundVkSha256: bareHex(entry.frozenNotesRefundVkSha256, 64),
      frozenDepositRefundVkSha256: bareHex(entry.frozenDepositRefundVkSha256, 64),
      unprocessedDepositRefundVkSha256: bareHex(entry.unprocessedDepositRefundVkSha256, 64),
      depositSubsidyManager: str(entry.depositSubsidyManager, ZERO_ADDRESS),
      withdrawalSubsidyManager: str(entry.withdrawalSubsidyManager, ZERO_ADDRESS),
      operationExecutor: str(entry.operationExecutor, ZERO_ADDRESS),
      fpcFunder: str(entry.fpcFunder, ZERO_ADDRESS),
      fpcBeneficiary: str(entry.fpcBeneficiary, fpc.address),
      fpcBeneficiarySalt: str(entry.fpcBeneficiarySalt, fpc.salt),
      ...(typeof entry.swapEscrowFactory === "string"
        ? { swapEscrowFactory: entry.swapEscrowFactory }
        : {}),
      nameRegistry: registry,
      accountMetadataRegistry: str(shared.accountMetadataRegistry),
      ...(str(shared.namePortal) ? { namePortal: str(shared.namePortal) } : {}),
      ...(str(shared.registrationController)
        ? { registrationController: str(shared.registrationController) }
        : {}),
      sipaFactory: str(shared.sipaFactory),
      sipaResolver: str(shared.sipaResolver, ZERO_ADDRESS),
      depositFeeStore: str(shared.depositFeeStore),
      token: str(shared.token),
      resolverProofVerifier: str(shared.resolverProofVerifier),
      zkTranscriptLib: str(shared.zkTranscriptLib, ZERO_ADDRESS),
      certManager: str(shared.certManager, ZERO_ADDRESS),
      nitroValidator: str(shared.nitroValidator, ZERO_ADDRESS),
      accountFactory: str(shared.accountFactory),
      entryPoint: str(shared.entryPoint),
      paymaster: str(shared.paymaster),
      ensDomain: str(shared.ensDomain),
      ensNode: str(shared.ensNode),
      resolverGatewayUrl: str(shared.resolverGatewayUrl),
      accountServiceUrl: str(shared.accountServiceUrl),
    }
  })
  const doc = { schemaVersion: "4" as const, deployments }
  for (const entry of deployments) extractPinnedOxideEnvTuple(doc, { portal: entry.portal })
  return doc
}

/** The tuple of the sandbox stream's current portal, read through the v4 document. */
export function sandboxTuple(v3: unknown, version: string): OxideEnvTuple {
  const doc = sandboxV4FromV3(record(v3, "document") as SandboxV3, version)
  const portal = String(doc.deployments.at(-1)?.portal)
  return extractPinnedOxideEnvTuple(doc, { portal }).tuple
}
