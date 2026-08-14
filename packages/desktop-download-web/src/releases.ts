import { useEffect, useState } from "react"

export const PLATFORM_KEYS = ["mac", "windows", "linux"] as const
export type PlatformKey = (typeof PLATFORM_KEYS)[number]

const REPO = "https://github.com/aztec-labs-eng/obsidion-wallet"

/**
 * Installers are distributed as GitHub release assets.
 * `releases/latest/download/<name>` is GitHub's stable permalink to the newest FULL release's
 * asset (pre-releases — the staging channel — are excluded), which works because the artifact
 * names carry no version (package.json `build.*.artifactName`). Every link on the page is one of
 * these hard-coded permalinks — nothing on the page depends on a fetch (`useLatestVersion` is
 * display-only garnish), so there is no loading or error state.
 */
export const ASSETS: Record<PlatformKey, { name: string; kind: string }> = {
  mac: { name: "zkmoney-desktop-mac-arm64.dmg", kind: ".dmg" },
  windows: { name: "zkmoney-desktop-windows-setup.exe", kind: ".exe installer" },
  linux: { name: "zkmoney-desktop-linux-x64.AppImage", kind: ".AppImage" },
}

export function downloadUrl(platform: PlatformKey): string {
  return `${REPO}/releases/latest/download/${ASSETS[platform].name}`
}

export const SHA256SUMS_URL = `${REPO}/releases/latest/download/SHA256SUMS`

/** The human-browsable list — older versions, pre-releases (staging), and release notes. */
export const ALL_RELEASES_URL = `${REPO}/releases`

const API_LATEST = "https://api.github.com/repos/aztec-labs-eng/obsidion-wallet/releases/latest"
const TAG_PREFIX = "desktop-v"

/**
 * The newest full release's version, for display only. Progressive enhancement: a failed,
 * rate-limited, or offline fetch must change nothing but the label, so every error collapses to
 * null silently. GitHub's `releases/latest` API resolves exactly like the download permalinks
 * (full releases only), so the label can never disagree with what the buttons serve.
 */
export function useLatestVersion(): string | null {
  const [version, setVersion] = useState<string | null>(null)

  useEffect(() => {
    const abort = new AbortController()
    fetch(API_LATEST, {
      signal: abort.signal,
      headers: { Accept: "application/vnd.github+json" },
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((release: unknown) => {
        const tag = (release as { tag_name?: unknown } | null)?.tag_name
        if (typeof tag === "string" && tag.startsWith(TAG_PREFIX)) {
          setVersion(tag.slice(TAG_PREFIX.length))
        }
      })
      .catch(() => {})
    return () => abort.abort()
  }, [])

  return version
}
