import { APPLE_ICLOUD_AAGUIDS, ZERO_AAGUID } from "@obsidion/core/constants"
import { bestEffort } from "@obsidion/core/errors"
import type { PasskeyAttachment } from "../ceremony/passkeyCeremony.js"
import { type DevicePosture, currentDevicePosture } from "./devicePosture.js"
import { PASSKEY_MANAGER_AAGUIDS } from "../rules/passkeyProviders.js"
import type { PasskeyPlatformAuthenticator } from "@obsidion/core/passkeyTelemetry"
import {
  type UserAgentInfo,
  UNKNOWN,
  currentUserAgentInfo,
  currentUserAgentInfoSync,
  versionBelow,
} from "./userAgentInfo.js"

export type PhoneReach = "ok" | "no-hybrid" | "below-floor" | "unknown"

export type PhoneReachInput = {
  posture: DevicePosture
  userAgent: UserAgentInfo
  capabilities?: Record<string, boolean>
}

export const MAC_SAFARI_FLOOR = "26"
export const MAC_FIREFOX_FLOOR = "139"

const DESKTOP_FLOORS: {
  os: UserAgentInfo["osFamily"]
  browser: UserAgentInfo["browserFamily"]
  floor: string
}[] = [
  { os: "macos", browser: "safari", floor: MAC_SAFARI_FLOOR },
  { os: "macos", browser: "firefox", floor: MAC_FIREFOX_FLOOR },
]

export function probePhoneReach(input: PhoneReachInput): PhoneReach {
  if (input.posture !== "laptop") return "ok"
  const { osFamily, browserFamily, browserVersionReported } = input.userAgent
  for (const { os, browser, floor } of DESKTOP_FLOORS) {
    if (
      osFamily === os &&
      browserFamily === browser &&
      versionBelow(browserVersionReported, floor)
    ) {
      return "below-floor"
    }
  }
  const hybrid = input.capabilities?.hybridTransport
  if (hybrid === false) return "no-hybrid"
  return hybrid === true ? "ok" : "unknown"
}

export const mayStartLaptopCeremony = (reach: PhoneReach): boolean => reach !== "below-floor"

const MISLABEL_FLOOR = "18.6"
const MISLABEL_CEILING = "26"

export function safariMislabelsCrossDevice(ua: UserAgentInfo): boolean {
  if (ua.osFamily !== "macos" || ua.browserFamily !== "safari") return false
  const version = ua.browserVersionReported
  if (version === UNKNOWN) return false
  return !versionBelow(version, MISLABEL_FLOOR) && versionBelow(version, MISLABEL_CEILING)
}

export function currentMisreportsCrossDevice(): boolean {
  return safariMislabelsCrossDevice(currentUserAgentInfoSync())
}

const SAFARI_LABEL_FLOOR = "26.4"

export const TRUSTED_CHROMIUM: readonly UserAgentInfo["browserFamily"][] = [
  "chrome",
  "edge",
  "brave",
]

export function trustsAttachmentLabel(ua: UserAgentInfo): boolean {
  if (ua.osFamily === "ios") return false
  if (ua.browserFamily === "firefox") return ua.osFamily !== "macos"
  if (ua.browserFamily !== "safari") return TRUSTED_CHROMIUM.includes(ua.browserFamily)
  const version = ua.browserVersionReported
  return version !== UNKNOWN && !versionBelow(version, SAFARI_LABEL_FLOOR)
}

export function currentTrustsAttachmentLabel(): boolean {
  return trustsAttachmentLabel(currentUserAgentInfoSync())
}

type CreatedClass = {
  authenticatorAttachment?: PasskeyAttachment
  aaguid?: string
  transports?: readonly string[]
}

export function mislabelledCreation(input: {
  reported: CreatedClass
  requested: PasskeyAttachment | undefined
  misreportsCrossDevice: boolean | undefined
}): boolean {
  const { reported } = input
  return (
    Boolean(input.misreportsCrossDevice) &&
    input.requested === "cross-platform" &&
    reported.aaguid !== undefined &&
    PASSKEY_MANAGER_AAGUIDS.has(reported.aaguid.toLowerCase()) &&
    reported.transports?.includes("hybrid") === true &&
    reported.authenticatorAttachment !== "cross-platform"
  )
}

export function mislabelledAssertion(input: {
  reportedAttachment: PasskeyAttachment | undefined
  posture: DevicePosture
  misreportsCrossDevice: boolean | undefined
}): boolean {
  return (
    Boolean(input.misreportsCrossDevice) &&
    input.posture === "laptop" &&
    input.reportedAttachment !== "cross-platform"
  )
}

type CapabilitiesStatic = { getClientCapabilities?: () => Promise<Record<string, boolean>> }

async function clientCapabilities(): Promise<Record<string, boolean> | undefined> {
  if (typeof PublicKeyCredential === "undefined") return undefined
  const read = (PublicKeyCredential as unknown as CapabilitiesStatic).getClientCapabilities
  if (typeof read !== "function") return undefined
  return bestEffort("passkey.capabilitiesUnread", (async () => read.call(PublicKeyCredential))())
}

export async function currentPlatformAuthenticator(): Promise<PasskeyPlatformAuthenticator> {
  try {
    if (typeof PublicKeyCredential === "undefined") return "unknown"
    const read: (() => Promise<unknown>) | undefined =
      PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable
    if (typeof read !== "function") return "unknown"
    const answer = await read.call(PublicKeyCredential)
    return answer === true ? "yes" : answer === false ? "no" : "unknown"
  } catch {
    return "unknown"
  }
}

export async function currentPhoneReach(posture: DevicePosture): Promise<PhoneReach> {
  if (posture !== "laptop") return "ok"
  const [userAgent, capabilities] = await Promise.all([
    currentUserAgentInfo(),
    clientCapabilities(),
  ])
  return probePhoneReach({ posture, userAgent, capabilities })
}

export type MissedAnswer = { attachment?: PasskeyAttachment; recordAaguid?: string }

export function macCopyMayBeWrong(
  answer: MissedAnswer | undefined,
  env: { posture: DevicePosture; osFamily: UserAgentInfo["osFamily"]; labelTrusted: boolean },
): boolean {
  if (env.posture !== "laptop" || env.osFamily !== "macos") return false
  if (answer?.attachment === "cross-platform" && env.labelTrusted) return false
  const made = answer?.recordAaguid?.toLowerCase()
  return !made || made === ZERO_AAGUID || APPLE_ICLOUD_AAGUIDS.includes(made)
}

export function currentMacCopyMayBeWrong(answer: MissedAnswer | undefined): boolean {
  return macCopyMayBeWrong(answer, {
    posture: currentDevicePosture(),
    osFamily: currentUserAgentInfoSync().osFamily,
    labelTrusted: currentTrustsAttachmentLabel() && !currentMisreportsCrossDevice(),
  })
}
