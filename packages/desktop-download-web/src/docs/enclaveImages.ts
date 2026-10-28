import { useEffect, useState } from "react"

/**
 * Where the enclave-images table reads from, per environment. Every source is public and answers
 * with `access-control-allow-origin: *`, so the page reads them from the browser:
 *
 * - `profileUrl` is the wallet's live config profile (`current.json`), which names the oxide
 *   manifest and the portal the wallet pins right now.
 * - `imagesUrl` is oxide's public CDN list of measured EIFs. It answers with S3 ListObjectsV2 XML,
 *   one `artifacts/enclave/<eifSha256>/` prefix per image, and serves
 *   `<imagesUrl>/<eifSha256>/oxide-tee.eif` and `<imagesUrl>/<eifSha256>/measurements.json`.
 *
 * The build picks the network: the production slot's build reads mainnet, and every other build
 * (staging, PR previews, local) reads testnet. See `__ENCLAVE_NETWORK__` in vite.config.ts.
 */
export type EnclaveSources = {
  network: "mainnet" | "testnet"
  profileUrl: string
  imagesUrl: string
}

export const MAINNET_SOURCES: EnclaveSources = {
  network: "mainnet",
  profileUrl: "https://cdn.zk.money/profiles/v5/current.json",
  imagesUrl: "https://cdn.oxide.zk.money/enclaves",
}

export const TESTNET_SOURCES: EnclaveSources = {
  network: "testnet",
  profileUrl: "https://cdn.staging.zk.money/profiles/v5/current.json",
  imagesUrl: "https://cdn.staging.oxide.zk.money/enclaves",
}

export function sourcesFor(network: EnclaveSources["network"]): EnclaveSources {
  return network === "mainnet" ? MAINNET_SOURCES : TESTNET_SOURCES
}

export const ENCLAVE_SOURCES: EnclaveSources = sourcesFor(__ENCLAVE_NETWORK__)

export type Deployment = { label: string; portal: string; pcr0: string }

export type ImageRow = {
  deployment: Deployment
  /** Null for a deployment whose image is not on the public list. */
  eifSha256: string | null
  pcr0: string
  /** The deployment the wallet pins right now. */
  current: boolean
}

const SHA256 = /^[0-9a-f]{64}$/
const IMAGE_PREFIX = /<Prefix>artifacts\/enclave\/([0-9a-f]{64})\/<\/Prefix>/g

/** One page of the list: the image hashes, and the token for the next page when there is one. */
export function parseImageList(xml: string): { shas: string[]; next: string | null } {
  const shas = [...xml.matchAll(IMAGE_PREFIX)].map((match) => match[1])
  const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml)
  const token = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1] ?? null
  return { shas, next: truncated ? token : null }
}

/** The PCR0 in a `measurements.json`, lowercase, or null when the document has none. */
export function parsePcr0(measurements: unknown): string | null {
  const pcr0 = (measurements as { Measurements?: { PCR0?: unknown } } | null)?.Measurements?.PCR0
  return typeof pcr0 === "string" && /^[0-9a-fA-F]{96}$/.test(pcr0) ? pcr0.toLowerCase() : null
}

/** The wallet's pinned oxide manifest and portal from a `current.json` profile. */
export function parsePin(profile: unknown): { manifestUrl: string; portal: string } | null {
  const doc = profile as { current?: unknown; versions?: Record<string, unknown> } | null
  if (typeof doc?.current !== "string") return null
  const oxide = (
    doc.versions?.[doc.current] as { oxide?: { manifestUrl?: unknown; portal?: unknown } }
  )?.oxide
  if (typeof oxide?.manifestUrl !== "string" || typeof oxide.portal !== "string") return null
  return { manifestUrl: oxide.manifestUrl, portal: oxide.portal }
}

/** The manifest's deployments that carry a PCR0, newest first. */
export function parseDeployments(manifest: unknown): Deployment[] {
  const entries = (manifest as { deployments?: unknown } | null)?.deployments
  if (!Array.isArray(entries)) return []
  return entries
    .flatMap((entry) => {
      const { label, portal, pcr0 } = entry as { label?: unknown; portal?: unknown; pcr0?: unknown }
      return typeof label === "string" &&
        typeof portal === "string" &&
        typeof pcr0 === "string" &&
        pcr0
        ? [{ label, portal, pcr0: pcr0.toLowerCase() }]
        : []
    })
    .reverse()
}

/**
 * One row per deployment, newest first, with the published image that matches its PCR0. An image
 * no deployment uses gets no row: no portal can register it. A PCR0 can match more than one
 * published image; any of them is valid, so the row takes the first.
 */
export function buildRows(
  deployments: Deployment[],
  images: { eifSha256: string; pcr0: string }[],
  pinnedPortal: string,
): ImageRow[] {
  const byPcr0 = new Map<string, string>()
  for (const image of images) if (!byPcr0.has(image.pcr0)) byPcr0.set(image.pcr0, image.eifSha256)
  const pinned = pinnedPortal.toLowerCase()
  return deployments.map((deployment) => ({
    deployment,
    eifSha256: byPcr0.get(deployment.pcr0) ?? null,
    pcr0: deployment.pcr0,
    current: deployment.portal.toLowerCase() === pinned,
  }))
}

async function getJson(url: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return response.json()
}

async function listImages(imagesUrl: string, signal: AbortSignal): Promise<string[]> {
  const shas: string[] = []
  let next: string | null = null
  do {
    const url = next
      ? `${imagesUrl}/?continuation-token=${encodeURIComponent(next)}`
      : `${imagesUrl}/`
    const response = await fetch(url, { signal })
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
    const page = parseImageList(await response.text())
    shas.push(...page.shas)
    next = page.next
  } while (next)
  return shas.filter((sha) => SHA256.test(sha))
}

export async function loadImageRows(
  sources: EnclaveSources,
  signal: AbortSignal,
): Promise<ImageRow[]> {
  const pin = parsePin(await getJson(sources.profileUrl, signal))
  if (!pin) throw new Error(`${sources.profileUrl}: no oxide pin`)
  const [manifest, shas] = await Promise.all([
    getJson(pin.manifestUrl, signal),
    listImages(sources.imagesUrl, signal),
  ])

  const images = await Promise.all(
    shas.map(async (eifSha256) => ({
      eifSha256,
      pcr0: await getJson(`${sources.imagesUrl}/${eifSha256}/measurements.json`, signal).then(
        parsePcr0,
        (error: unknown) => {
          if (signal.aborted) throw error
          return null
        },
      ),
    })),
  )
  return buildRows(
    parseDeployments(manifest),
    images.flatMap((image) =>
      image.pcr0 ? [{ eifSha256: image.eifSha256, pcr0: image.pcr0 }] : [],
    ),
    pin.portal,
  )
}

export type ImagesState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; rows: ImageRow[] }

export function useEnclaveImages(sources: EnclaveSources): ImagesState {
  const [state, setState] = useState<ImagesState>({ status: "loading" })

  useEffect(() => {
    const abort = new AbortController()
    loadImageRows(sources, abort.signal)
      .then((rows) => setState({ status: "ready", rows }))
      .catch(() => {
        if (!abort.signal.aborted) setState({ status: "error" })
      })
    return () => abort.abort()
  }, [sources])

  return state
}
