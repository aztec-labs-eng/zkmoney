import type { PrfSlot } from "@obsidion/core/types"
import type { PasskeyAttachment, PasskeyHint } from "../ceremony/passkeyCeremony.js"
import type { DevicePosture } from "./devicePosture.js"
import { LocalPasskeyRequiredError, PhoneRequiredError } from "./passkeyErrors.js"

export type { PrfSlot }

/** Local reads land the account's value in `second`, cross-device reads in `first` (the route table). */
export const slotForAttachment = (attachment: PasskeyAttachment): PrfSlot =>
  attachment === "platform" ? "second" : "first"

/** How a roaming hardware key is reached. A phone over QR reports `hybrid` instead. */
const PHYSICAL_TRANSPORTS: ReadonlySet<string> = new Set(["usb", "nfc", "ble", "smart-card"])

/**
 * A security key: another device's authenticator that the browser says is reached only over a
 * physical transport. Everything else is treated as a phone — a list naming a transport this code
 * does not know, an empty list, no list at all, or a local answer — so a key the browser described
 * poorly meets the backup gate and is refused rather than quietly exempted.
 */
export function isSecurityKey(response: {
  authenticatorAttachment?: PasskeyAttachment
  // Required key, possibly-undefined value: only a creation response carries transports, and an
  // assertion passed here would silently answer "not a key" on a route that holds one.
  transports: readonly string[] | undefined
}): boolean {
  if (response.authenticatorAttachment !== "cross-platform") return false
  const { transports } = response
  if (!transports?.length) return false
  return transports.every((transport) => PHYSICAL_TRANSPORTS.has(transport))
}

/** A laptop must have been answered by a phone; a phone, at creation, by itself. */
export function checkRoute(
  posture: DevicePosture,
  attachment: PasskeyAttachment | undefined,
  creating: boolean,
): void {
  if (posture === "laptop" && attachment !== "cross-platform") throw new PhoneRequiredError()
  if (creating && posture === "phone" && attachment !== "platform") {
    throw new LocalPasskeyRequiredError()
  }
}

/** The authenticator class a posture asks for: a phone its own, everything else a phone over the cross-device route. */
export const requestedAttachment = (posture: DevicePosture): PasskeyAttachment =>
  posture === "laptop" ? "cross-platform" : "platform"

/** The device's own authenticator, as a transport list names it. */
const LOCAL_TRANSPORT = "internal"

/** Every route a laptop accepts: a phone over QR, or a hardware key on any physical transport. */
const CROSS_DEVICE_TRANSPORTS: readonly string[] = ["hybrid", ...PHYSICAL_TRANSPORTS]

/**
 * The transports a ceremony may offer for a recorded credential. A laptop never offers the device's
 * own: the route rule refuses an answer from it, so the copy synced to this computer would sit at
 * the top of the browser's list as a dead end. A record that names nothing else — no transports at
 * all, or only `internal` — falls back to the cross-device set rather than to nothing, because an
 * empty list is what lets the browser hand the ceremony to that synced copy anyway.
 */
export function offerableTransports(
  posture: DevicePosture,
  transports?: readonly string[],
): readonly string[] | undefined {
  if (posture !== "laptop") return transports?.length ? transports : undefined
  const offered = transports?.filter((t) => t !== LOCAL_TRANSPORT) ?? []
  return offered.length ? offered : CROSS_DEVICE_TRANSPORTS
}

/**
 * Steering for the browser sheet, sent only where a consumer asks for it. A laptop may use a phone
 * over QR or a security key, and a hint leans the sheet towards the route it names — decisively at
 * creation, which also asks for a cross-device authenticator outright, and as a preference the
 * browser may overrule at sign-in. None is sent by default, so the browser offers both. Phones send
 * none either way: their own passkey is the only route the policy accepts there.
 */
export function hintsFor(
  posture: DevicePosture,
  laptopHints?: readonly PasskeyHint[] | null,
): readonly PasskeyHint[] | undefined {
  if (posture !== "laptop" || !laptopHints?.length) return undefined
  return laptopHints
}

/** The only two routes a laptop sign-in can end on; the route rule refuses everything else. */
const LAPTOP_SIGN_IN_HINTS: readonly PasskeyHint[] = ["hybrid", "security-key"]

/**
 * Steering for a sign-in. A laptop names both routes it accepts, because `checkRoute` refuses a
 * local answer there — so this describes the rule rather than expressing a preference, and the
 * synced copy the sheet would otherwise list first is one the wallet cannot use. Both are named:
 * `hybrid` alone risks a sheet that hides the security-key option. A consumer's own hints still
 * win, and `null` still sends none.
 *
 * A phone sends none. Its sign-in legitimately accepts another phone over QR, so steering there
 * would push those users off the route they need.
 */
export function signInHintsFor(
  posture: DevicePosture,
  laptopHints?: readonly PasskeyHint[] | null,
): readonly PasskeyHint[] | undefined {
  if (posture !== "laptop" || laptopHints === null) return undefined
  return laptopHints?.length ? laptopHints : LAPTOP_SIGN_IN_HINTS
}
