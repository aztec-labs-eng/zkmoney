import { useEffect, useState } from "react"

export const PLATFORM_KEYS = ["mac", "windows", "linux"] as const
export type PlatformKey = (typeof PLATFORM_KEYS)[number]

export type PlatformAsset = {
  kind: string
  url: string
  sha256: string
  size: number
}

export type LatestIndex = {
  version: string
  tag: string
  publishedAt: string
  sha256sums: string
  platforms: Partial<Record<PlatformKey, PlatformAsset>>
}

/**
 * Release index published next to the installers; refreshed per release without a page redeploy.
 * `pnpm dev` defaults to the mock CDN served by vite.config.ts so the page renders populated;
 * `VITE_LATEST_JSON_URL` overrides in any mode (point it at the real URL to dev against live
 * data, or at a bogus path to see the unavailable state).
 */
export const LATEST_JSON_URL =
  import.meta.env.VITE_LATEST_JSON_URL ??
  (import.meta.env.DEV ? "/__mock/desktop/latest.json" : "https://dl.zk.money/desktop/latest.json")

export type LatestState =
  | { status: "loading" }
  | { status: "ready"; latest: LatestIndex }
  | { status: "error" }

/**
 * SHA256SUMS is linked from the GitHub release, not the CDN: the checksums only guard against a
 * compromised download if they come from separate infrastructure than the installers. The URL is
 * built here from the tag — hard-coding the repo origin — rather than read from the CDN-served
 * manifest, so a tampered manifest can't point the link elsewhere. The manifest's own
 * `sha256sums` (the CDN copy) is only a fallback for an index without a tag.
 */
export function sha256sumsUrl(latest: LatestIndex): string | null {
  if (!latest.tag) return latest.sha256sums || null
  return `https://github.com/aztec-labs-eng/obsidion-wallet/releases/download/${encodeURIComponent(
    latest.tag,
  )}/SHA256SUMS`
}

/** Keeps only well-formed platform entries so a partial index still renders the platforms it has. */
function parse(raw: unknown): LatestIndex | null {
  if (typeof raw !== "object" || raw === null) return null
  const o = raw as Record<string, unknown>
  if (typeof o.version !== "string") return null

  const platforms: Partial<Record<PlatformKey, PlatformAsset>> = {}
  const src = (
    typeof o.platforms === "object" && o.platforms !== null ? o.platforms : {}
  ) as Record<string, unknown>
  for (const key of PLATFORM_KEYS) {
    const entry = src[key]
    if (typeof entry !== "object" || entry === null) continue
    const e = entry as Record<string, unknown>
    if (typeof e.url !== "string" || !e.url) continue
    platforms[key] = {
      kind: typeof e.kind === "string" ? e.kind : "",
      url: e.url,
      sha256: typeof e.sha256 === "string" ? e.sha256 : "",
      size: typeof e.size === "number" ? e.size : 0,
    }
  }

  return {
    version: o.version,
    tag: typeof o.tag === "string" ? o.tag : "",
    publishedAt: typeof o.publishedAt === "string" ? o.publishedAt : "",
    sha256sums: typeof o.sha256sums === "string" ? o.sha256sums : "",
    platforms,
  }
}

export function useLatest(): LatestState {
  const [state, setState] = useState<LatestState>({ status: "loading" })

  useEffect(() => {
    let live = true
    fetch(LATEST_JSON_URL, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((raw) => {
        const latest = parse(raw)
        if (!live) return
        setState(latest ? { status: "ready", latest } : { status: "error" })
      })
      .catch(() => {
        if (live) setState({ status: "error" })
      })
    return () => {
      live = false
    }
  }, [])

  return state
}

export function formatSize(bytes: number): string {
  if (!bytes) return ""
  const mb = bytes / 1000 / 1000
  return mb >= 1000 ? `${(mb / 1000).toFixed(2)} GB` : `${mb.toFixed(1)} MB`
}

export function fileName(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() || "")
  } catch {
    return url.split("/").pop() || ""
  }
}
