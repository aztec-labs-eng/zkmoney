import type { PrfSlot } from "@obsidion/core/types"
import type { PasskeyAttachment, PasskeyHint } from "../ceremony/passkeyCeremony.js"
import type { DevicePosture } from "./devicePosture.js"
import { LocalPasskeyRequiredError, PhoneRequiredError } from "./passkeyErrors.js"

export type { PrfSlot }

/** Local reads land the account's value in `second`, cross-device reads in `first` (the route table). */
export const slotForAttachment = (attachment: PasskeyAttachment): PrfSlot =>
  attachment === "platform" ? "second" : "first"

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

export const DEFAULT_LAPTOP_HINTS: readonly PasskeyHint[] = ["hybrid"]

/**
 * Steering for the browser sheet. Laptops send `laptopHints` (the default steers to a phone;
 * `null` sends none, for virtual authenticators the hint would steer away from); phones send none.
 */
export function hintsFor(
  posture: DevicePosture,
  laptopHints?: readonly PasskeyHint[] | null,
): readonly PasskeyHint[] | undefined {
  if (posture !== "laptop" || laptopHints === null) return undefined
  return laptopHints ?? DEFAULT_LAPTOP_HINTS
}
