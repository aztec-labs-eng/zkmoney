/**
 * Build-time proof that this bundle can serve every contract version the profile and its oxide
 * manifests still reference: each declared class id is this build's own compile or a vendored
 * artifact, and each declared interface id has an adapter. A miss fails `vite build` naming the
 * contract and where it was referenced, so it is never a user's boot that finds out.
 */
import {
  type ContractFamily,
  isContractFamily,
  OXIDE_TUPLE_FAMILIES,
  SUPPORTED_INTERFACE_IDS,
} from "@obsidion/core/constants"
import { parseDeployment } from "@obsidion/core/oxide"
import { type ConfigProfile, contractVersions, isSupportedVersion } from "@obsidion/config-client"

export interface ClassReference {
  family: ContractFamily
  classId: string
  interfaceId?: string
  /** Where the reference was read, for the failure message. */
  where: string
}

/** What the bundle ships, as the coverage check needs it. Keyed by lowercase class id. */
export interface BuildArtifacts {
  currentClassId(family: ContractFamily): Promise<string>
  vendored: ReadonlyMap<string, { family: ContractFamily; interfaceId: string }>
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

/** Every class the profile's versions and their manifests declare for a versioned family. */
export async function collectClassReferences(
  profile: ConfigProfile,
  fetchImpl: typeof fetch = fetch,
): Promise<ClassReference[]> {
  const refs: ClassReference[] = []
  for (const row of contractVersions(profile)) {
    if (!isContractFamily(row.name)) continue
    refs.push({
      family: row.name,
      classId: row.classId.toLowerCase(),
      ...(row.interfaceId ? { interfaceId: row.interfaceId } : {}),
      where: `profile version ${row.version}`,
    })
  }

  const manifestUrls = new Set(
    Object.values(profile.versions)
      .filter(isSupportedVersion)
      .map((v) => v.oxide.manifestUrl),
  )
  for (const url of manifestUrls) {
    let manifest: unknown
    try {
      const response = await fetchImpl(url)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      manifest = await response.json()
    } catch (e) {
      throw new Error(`cannot read the oxide manifest ${url}: ${(e as Error).message}`)
    }
    const deployments = isRecord(manifest) ? manifest.deployments : undefined
    if (!Array.isArray(deployments)) {
      throw new Error(`cannot read the oxide manifest ${url}: no deployments[]`)
    }
    for (const entry of deployments) {
      if (!isRecord(entry)) continue
      const { tuple } = parseDeployment(entry)
      for (const [field, family] of Object.entries(OXIDE_TUPLE_FAMILIES)) {
        const decl = tuple.contracts?.[field]
        if (!decl) continue
        refs.push({
          family,
          classId: decl.classId.toLowerCase(),
          interfaceId: decl.interfaceId,
          where: `manifest ${url} entry ${tuple.version}`,
        })
      }
    }
  }
  return refs
}

export async function assertArtifactCoverage(
  refs: readonly ClassReference[],
  build: BuildArtifacts,
): Promise<void> {
  const misses: string[] = []
  for (const ref of refs) {
    const supported = SUPPORTED_INTERFACE_IDS[ref.family] as readonly string[]
    if (ref.interfaceId && !supported.includes(ref.interfaceId)) {
      misses.push(`${ref.family} interface ${ref.interfaceId} has no adapter (${ref.where})`)
    }
    const vendored = build.vendored.get(ref.classId)
    const vendoredHit =
      vendored !== undefined &&
      vendored.family === ref.family &&
      (ref.interfaceId === undefined || ref.interfaceId === vendored.interfaceId)
    if (!vendoredHit && ref.classId !== (await build.currentClassId(ref.family))) {
      if (vendored) {
        misses.push(
          `${ref.family} class ${ref.classId} is vendored under family ${vendored.family} / interface ${vendored.interfaceId}, not ${ref.family} (${ref.where})`,
        )
      } else {
        misses.push(`${ref.family} class ${ref.classId} has no artifact (${ref.where})`)
      }
    }
  }
  if (misses.length > 0) {
    throw new Error(
      `this build cannot serve every referenced contract version:\n  ${misses.join("\n  ")}`,
    )
  }
}

/** The bundle's own artifacts. Imported lazily: `vite dev` and a URL-less build never load them. */
export async function bundledArtifacts(): Promise<BuildArtifacts> {
  const [{ currentClassId }, { VENDORED_ARTIFACTS }] = await Promise.all([
    import("@obsidion/sdk"),
    import("@obsidion/contracts/vendored"),
  ])
  return {
    currentClassId,
    vendored: new Map(
      Object.entries(VENDORED_ARTIFACTS).map(([id, entry]) => [
        id.toLowerCase(),
        { family: entry.family, interfaceId: entry.interfaceId },
      ]),
    ),
  }
}
