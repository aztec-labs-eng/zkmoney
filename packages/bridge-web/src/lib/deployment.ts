import { isAddress, type Address } from "viem"

/**
 * The live zk.money deployment, read the way the wallet reads it: the published config profile
 * names the oxide manifest and the portal in use, and the manifest entry for that portal carries
 * the Resolver and its gateway. Both documents are public and CORS-open. An env override
 * (`VITE_SIPA_RESOLVER`) wins, for previews against another deployment.
 */

export const PROFILE_URL = "https://cdn.zk.money/profiles/v5/current.json"

export interface Deployment {
  portal: Address
  sipaResolver: Address
  resolverGatewayUrl?: string
  manifestUrl: string
}

interface Profile {
  current?: string
  versions?: Record<string, { oxide?: { manifestUrl?: string; portal?: string } }>
}

interface Manifest {
  deployments?: { portal?: string; sipaResolver?: string; resolverGatewayUrl?: string }[]
}

let cached: Promise<Deployment> | undefined

export function loadDeployment(fetchImpl: typeof fetch = fetch): Promise<Deployment> {
  cached ??= fetchDeployment(fetchImpl).catch((e) => {
    cached = undefined
    throw e
  })
  return cached
}

async function fetchDeployment(fetchImpl: typeof fetch): Promise<Deployment> {
  const profile = (await getJson(fetchImpl, PROFILE_URL)) as Profile
  const version = profile.current ?? latestVersion(profile)
  const oxide = version ? profile.versions?.[version]?.oxide : undefined
  if (!oxide?.manifestUrl || !oxide.portal || !isAddress(oxide.portal)) {
    throw new Error("zk.money profile names no oxide deployment")
  }
  const manifest = (await getJson(fetchImpl, oxide.manifestUrl)) as Manifest
  const entry = manifest.deployments?.find((d) => d.portal?.toLowerCase() === oxide.portal!.toLowerCase())
  if (!entry?.sipaResolver || !isAddress(entry.sipaResolver)) {
    throw new Error(`manifest has no resolver for portal ${oxide.portal}`)
  }
  const override = import.meta.env?.VITE_SIPA_RESOLVER as string | undefined
  return {
    portal: oxide.portal as Address,
    sipaResolver: (override && isAddress(override) ? override : entry.sipaResolver) as Address,
    resolverGatewayUrl: entry.resolverGatewayUrl,
    manifestUrl: oxide.manifestUrl,
  }
}

/** Highest semver key in `versions`, for a profile without `current`. */
export function latestVersion(profile: Profile): string | undefined {
  const keys = Object.keys(profile.versions ?? {})
  return keys.sort((a, b) => compareSemver(b, a))[0]
}

function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map(Number)
  const pb = b.split(".").map(Number)
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

async function getJson(fetchImpl: typeof fetch, url: string): Promise<unknown> {
  const res = await fetchImpl(url, { cache: "no-store" })
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return res.json()
}
