import { ASSETS, type PlatformKey } from "./releases"

export const PLATFORM_LABELS: Record<PlatformKey, string> = {
  mac: "macOS",
  windows: "Windows",
  linux: "Linux",
}

/** How a build is named in prose: "Apple Silicon Macs", "Windows", "Linux". */
export const DEVICE_LABELS: Record<PlatformKey, string> = {
  mac: "Macs",
  windows: "Windows",
  linux: "Linux",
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
export function verifyCommand(platform: PlatformKey, installer = ""): string {
  const name = installer || ASSETS[platform].name
  switch (platform) {
    // Kept byte-identical with content/run-locally/desktop.md's "Verifying your download" —
    // the guide is canonical; update both together.
    case "mac":
      return "shasum -a 256 --check --ignore-missing SHA256SUMS"
    case "linux":
      return "sha256sum --check --ignore-missing SHA256SUMS"
    case "windows":
      // Quoted for consistency with the guide. Get-FileHash defaults to SHA256.
      return `Get-FileHash "${name}"`
  }
}
