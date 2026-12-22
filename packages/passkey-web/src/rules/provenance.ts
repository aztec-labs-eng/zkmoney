import type { PasskeyAttachment, PasskeyHint } from "../ceremony/passkeyCeremony.js"
import {
  type Chip,
  type CreationContext,
  type HandleOsVersion,
  MAX_VERSION_COMPONENT,
  UNKNOWN_PROVENANCE,
  type UserHandleProvenance,
} from "../ceremony/userHandle.js"
import type { DevicePosture } from "../browser/devicePosture.js"
import type { PasskeyMadeOn } from "@obsidion/core/passkeyTelemetry"
import type { UserAgentInfo } from "../browser/userAgentInfo.js"

export type CreationProvenanceInput = {
  posture: DevicePosture
  userAgent?: UserAgentInfo
  requested?: PasskeyAttachment
  laptopHints?: readonly PasskeyHint[] | null
}

type LaptopRoute = "local" | "qr" | "key"

function laptopRouteFor(
  requested: PasskeyAttachment | undefined,
  laptopHints: readonly PasskeyHint[] | null | undefined,
): LaptopRoute | undefined {
  if (requested === "platform") return "local"
  if (laptopHints === null) return undefined
  if (laptopHints?.length === 1 && laptopHints[0] === "security-key") return "key"
  return "qr"
}

const LAPTOP_CONTEXTS: Readonly<
  Record<"mac" | "windows" | "other", Readonly<Record<LaptopRoute, CreationContext>>>
> = {
  mac: { local: "mac_local", qr: "mac_qr", key: "mac_key" },
  windows: { local: "windows_local", qr: "windows_qr", key: "windows_key" },
  other: { local: "laptop_other_local", qr: "laptop_other_qr", key: "laptop_other_key" },
}

const STRICT_VERSION = /^\d+(\.\d+){0,2}$/

export function handleOsVersionFor(reported: string): HandleOsVersion {
  if (!STRICT_VERSION.test(reported)) return {}
  const [major, minor, patch] = reported.split(".").map(Number)
  if ([major, minor, patch].some((part) => part !== undefined && part > MAX_VERSION_COMPONENT))
    return {}
  return {
    ...(major !== undefined ? { major } : {}),
    ...(minor !== undefined ? { minor } : {}),
    ...(patch !== undefined ? { patch } : {}),
  }
}

const chipFor = (architecture: string | undefined): Chip =>
  architecture === "arm" || architecture === "x86" ? architecture : "unknown"

function ownClaimsFor(
  userAgent: UserAgentInfo | undefined,
): Pick<UserHandleProvenance, "osVersion" | "chip"> {
  return {
    osVersion: userAgent?.osVersionFromHints ? handleOsVersionFor(userAgent.osVersionReported) : {},
    chip: chipFor(userAgent?.architectureReported),
  }
}

export function creationProvenanceFor(input: CreationProvenanceInput): UserHandleProvenance {
  const os = input.userAgent?.osFamily ?? "unknown"
  if (input.posture === "phone") {
    const context: CreationContext =
      os === "ios" ? "ios_browser" : os === "android" ? "android_browser" : "phone_other"
    return { context, ...ownClaimsFor(input.userAgent) }
  }
  const route = laptopRouteFor(input.requested, input.laptopHints)
  if (!route) return UNKNOWN_PROVENANCE
  const context =
    LAPTOP_CONTEXTS[os === "macos" ? "mac" : os === "windows" ? "windows" : "other"][route]
  return route === "local"
    ? { context, ...ownClaimsFor(input.userAgent) }
    : { context, osVersion: {}, chip: "unknown" }
}

export const madeOnFor = (provenance: UserHandleProvenance | undefined): PasskeyMadeOn =>
  provenance?.context ?? "unknown"
