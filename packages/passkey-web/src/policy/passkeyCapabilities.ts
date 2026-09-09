import type { DevicePosture } from "./devicePosture.js"
import { type UserAgentInfo, currentUserAgentInfo, versionBelow } from "./userAgentInfo.js"

/**
 * Whether this browser can hand a passkey ceremony to a phone at all. Asked on a laptop before the
 * explainer is shown, so the steps can name a route that exists instead of a QR code that leads
 * nowhere. `false` from the browser means unsupported; an absent answer means unknown and proceeds.
 * Reaching no phone is not the same as reaching no authenticator — see `mayStartLaptopCeremony`.
 */
export type PhoneReach = "ok" | "no-hybrid" | "below-floor" | "unknown"

export type PhoneReachInput = {
  posture: DevicePosture
  userAgent: UserAgentInfo
  /** `PublicKeyCredential.getClientCapabilities()`'s answer, or undefined when unavailable. */
  capabilities?: Record<string, boolean>
}

/** Desktop browsers below these versions have no working cross-device route. */
const DESKTOP_FLOORS: {
  os: UserAgentInfo["osFamily"]
  browser: UserAgentInfo["browserFamily"]
  floor: string
}[] = [
  { os: "macos", browser: "safari", floor: "18" },
  { os: "macos", browser: "firefox", floor: "139" },
]

export function probePhoneReach(input: PhoneReachInput): PhoneReach {
  if (input.posture !== "laptop") return "ok"
  // The floors decide first. A browser below one is refused whatever it claims about hybrid, and
  // browsers below these floors do report the capability, so reading it first would hide them.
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

/**
 * Whether a laptop ceremony may start at all. Only a browser below the floor is refused: one that
 * reports no route to a phone can still reach a security key over USB, and the steps say so.
 */
export const mayStartLaptopCeremony = (reach: PhoneReach): boolean => reach !== "below-floor"

type CapabilitiesStatic = { getClientCapabilities?: () => Promise<Record<string, boolean>> }

/** `lib.dom` declares the static as a plain object, so it is read through a cast, never merged. */
async function clientCapabilities(): Promise<Record<string, boolean> | undefined> {
  if (typeof PublicKeyCredential === "undefined") return undefined
  const read = (PublicKeyCredential as unknown as CapabilitiesStatic).getClientCapabilities
  if (typeof read !== "function") return undefined
  try {
    return await read.call(PublicKeyCredential)
  } catch {
    return undefined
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
