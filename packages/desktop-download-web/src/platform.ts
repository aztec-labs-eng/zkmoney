import type { PlatformKey } from "./latest"

export const PLATFORM_LABELS: Record<PlatformKey, string> = {
  mac: "macOS",
  windows: "Windows",
  linux: "Linux",
}

const KIND_LABELS: Record<string, string> = {
  dmg: ".dmg",
  zip: ".zip",
  nsis: ".exe installer",
  AppImage: ".AppImage",
}

export function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind
}

/**
 * Best-effort OS guess for the primary download. Deliberately coarse: an unrecognised or mobile
 * platform yields null and the page then offers every build instead of guessing wrong.
 */
export function detectPlatform(): PlatformKey | null {
  if (typeof navigator === "undefined") return null
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
  const raw = (nav.userAgentData?.platform ?? nav.platform ?? "").toLowerCase()

  // Phones and tablets have no desktop build; report unknown rather than mapping Android to Linux.
  if (/android|iphone|ipad|ipod/.test(raw)) return null
  if (raw.includes("mac")) return "mac"
  if (raw.includes("win")) return "windows"
  if (raw.includes("linux") || raw.includes("x11") || raw.includes("cros")) return "linux"
  return null
}

/** PowerShell has no checksum-file verifier, so Windows compares a single hash by eye. */
export function verifyCommand(platform: PlatformKey, installer: string): string {
  const name = installer || "<installer>"
  switch (platform) {
    // Kept byte-identical with USER-GUIDE.md's "Verifying your download" —
    // the guide is canonical; update both together.
    case "mac":
      return "shasum -a 256 --check --ignore-missing SHA256SUMS"
    case "linux":
      return "sha256sum --check --ignore-missing SHA256SUMS"
    case "windows":
      // Quoted: installer names contain spaces. Get-FileHash defaults to SHA256.
      return `Get-FileHash "${name}"`
  }
}
