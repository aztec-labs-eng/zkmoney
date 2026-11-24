/**
 * Counts the hand-off to the phone that leads the sign-up sheet a closed prompt re-opens: every card
 * shown and every control tapped. Displays and taps, never people: the events carry no identifier
 * and no link, only the laptop's OS and the control.
 */
import {
  currentUserAgentInfoSync,
  leadsWithPhoneHandoff,
  type SheetReopen,
} from "@obsidion/passkey-web"
import { fireOnboardingEvent } from "../../lib/analytics"

/** Show QR code, Copy link, or the sheet's Continue on another option or on the key. */
export type PhoneHandoffControl = "phone_link" | "copy_link" | "try_again" | "security_key"

const os = () => currentUserAgentInfoSync().osFamily

/**
 * The sign-up re-opens its sheet after `creation` ended: counted through `fire`, the sign-up's own
 * channel, where the card leads it.
 */
export function phoneHandoffReopened(
  creation: Parameters<typeof leadsWithPhoneHandoff>[0]["creation"],
  reopened: SheetReopen,
  fire: typeof fireOnboardingEvent,
): void {
  if (!leadsWithPhoneHandoff({ creation, os: os(), reopened })) return
  fire("onboarding_phone_handoff_shown", { os: os() })
}

/** One of the card's controls, or the sheet's Continue under it, was tapped. */
export function phoneHandoffTapped(control: PhoneHandoffControl): void {
  fireOnboardingEvent("onboarding_phone_handoff_exit", { os: os(), control })
}
