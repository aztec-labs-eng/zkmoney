/**
 * Emit the deployment manifest's contracts + vkeys slice (the shape publish-manifest.sh embeds
 * under versions[].contracts / versions[].vkeys) for one network and registry slot.
 *
 * The registry stores per-network address maps and drift hashes but no class ids; class ids are
 * a pure function of the artifact, so they are computed here from the checkout's compiled
 * artifacts — the same artifacts the deploy ran with (the manifest entry's gitSha IS this
 * checkout). accountFactory comes from the oxide env tuple (OXIDE_MANIFEST_URL/OXIDE_VERSION,
 * same resolution the ClaimFPC deploy uses); vkeys from the ZKJWT_VKEY_HASH constant deploy.ts
 * regenerates.
 *
 * Usage: pnpm exec tsx scripts/emit-manifest-contracts.ts --network testnet --version 0.0.3
 * Prints the JSON slice to stdout; all diagnostics go to stderr. Missing inputs fail loudly.
 */

import { parseArgs } from "node:util"
import { readFileSync } from "node:fs"
import { resolve as resolvePath, dirname } from "node:path"
import { fileURLToPath } from "node:url"

import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { SchnorrAccountContractArtifact } from "@aztec/accounts/schnorr"
import { getHardcodedArtifact } from "@obsidion/contracts"
import { DEFAULT_CONTRACTS, ZKJWT_VKEY_HASH } from "@obsidion/core/constants"
import type { ContractName } from "@obsidion/core/types"

import type { Network } from "@obsidion/core/constants"

import { loadOxideTupleForDeploy } from "../src/oxideEnv.js"

const HERE = dirname(fileURLToPath(import.meta.url))
const REGISTRY_DIR = resolvePath(HERE, "../address-registry")

const hardcoded = (contract: ContractName) => () => getHardcodedArtifact(contract)

/** Deployed instances: registry address for the network + classId from the artifact. The admin
 * account is not a ContractName — its artifact is the Schnorr account class the deploy uses. */
const DEPLOYED = [
  { manifestName: "adminAccount", registryName: "adminAccount", artifact: async () => SchnorrAccountContractArtifact },
  { manifestName: "sponsorFPC", registryName: "sponsorFPC", artifact: hardcoded(DEFAULT_CONTRACTS.sponsorFPC) },
  { manifestName: "obsidionFPC", registryName: "obsidionFPC", artifact: hardcoded(DEFAULT_CONTRACTS.obsidionFPC) },
  { manifestName: "oidcKeyRegistry", registryName: "oidcKeyRegistry", artifact: hardcoded(DEFAULT_CONTRACTS.oidcKeyRegistry) },
  { manifestName: "passwordFPC", registryName: "passwordFPC", artifact: hardcoded(DEFAULT_CONTRACTS.passwordFPC) },
  { manifestName: "claimFpc", registryName: "claimFpc", artifact: hardcoded(DEFAULT_CONTRACTS.claimFpc) },
  { manifestName: "assertedToken", registryName: "assertedToken", artifact: hardcoded(DEFAULT_CONTRACTS.assertedToken) },
] as const

/** Class-only entries: never instance-deployed by us, the class id is the whole pin. */
const CLASS_ONLY = [
  { manifestName: "paylinkDirect", artifact: hardcoded(DEFAULT_CONTRACTS.paylinkDirect) },
  { manifestName: "paylinkEmail", artifact: hardcoded(DEFAULT_CONTRACTS.paylinkEmail) },
  { manifestName: "alphaAccount", artifact: hardcoded(DEFAULT_CONTRACTS.obsidionAccountAlpha) },
] as const

type ArtifactLoader = () => Promise<Parameters<typeof getContractClassFromArtifact>[0]>

async function classIdOf(artifact: ArtifactLoader): Promise<string> {
  return (await getContractClassFromArtifact(await artifact())).id.toString()
}

async function main() {
  const { values } = parseArgs({
    options: {
      network: { type: "string" },
      version: { type: "string" },
      registryPath: { type: "string" },
    },
  })
  const network = values.network as Network | undefined
  const version = values.version
  if (!network || !version) throw new Error("--network and --version are required")

  const registryPath =
    values.registryPath ?? resolvePath(REGISTRY_DIR, "deployed-contracts.json")
  const registry = JSON.parse(readFileSync(registryPath, "utf8")) as Record<
    string,
    Record<string, Record<string, unknown>>
  >
  const slot = registry[version]
  if (!slot) throw new Error(`registry has no slot "${version}" (${registryPath})`)

  const contracts: Record<string, unknown> = {}

  // accountFactory: the L1 initCode target, pinned by the oxide env tuple.
  const tuple = await loadOxideTupleForDeploy(network, resolvePath(REGISTRY_DIR, "sandbox.json"))
  if (!tuple.accountFactory) {
    throw new Error("oxide env tuple has no accountFactory — cannot emit the contracts block")
  }
  contracts.accountFactory = { address: tuple.accountFactory }

  for (const { manifestName, registryName, artifact } of DEPLOYED) {
    const entry = slot[registryName]
    const address = (entry?.address as Record<string, string> | undefined)?.[network]
    if (!address) continue // not deployed on this network (e.g. assertedToken pre-bridge)

    const record: Record<string, unknown> = { address, classId: await classIdOf(artifact) }

    const configHash = entry?.configHash as Record<string, string> | string | undefined
    const policyManifest = entry?.policyManifest as Record<string, unknown> | undefined
    const meta: Record<string, unknown> = {}
    const hash = typeof configHash === "string" ? configHash : configHash?.[network]
    if (hash) meta.configHash = hash
    if (policyManifest?.[network]) meta.policyManifest = policyManifest[network]
    if (Object.keys(meta).length > 0) record.meta = meta

    contracts[manifestName] = record
  }

  for (const { manifestName, artifact } of CLASS_ONLY) {
    contracts[manifestName] = { classId: await classIdOf(artifact) }
  }

  process.stdout.write(JSON.stringify({ contracts, vkeys: { zkJwtVkeyHash: ZKJWT_VKEY_HASH } }))
}

main().catch((err) => {
  console.error(`emit-manifest-contracts: ${err instanceof Error ? err.message : err}`)
  process.exit(1)
})
