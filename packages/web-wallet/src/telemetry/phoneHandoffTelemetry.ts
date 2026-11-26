/**
 * Counts the sign-up sheet's hand-off to the phone where this computer can't reach one: every time
 * its QR code shows, and each control tapped. Displays and taps, never people: the events carry no
 * identifier and no link, only the computer's OS and the control.
 */
import { currentUserAgentInfoSync } from "../platform/auth/passkey/browser/userAgentInfo"
import type { Analytics } from "../lib/analytics"

/** Copy link, or Back to the sheet's options. */
export type PhoneHandoffControl = "copy_link" | "back"

const os = () => currentUserAgentInfoSync().osFamily

/** Continue on the phone showed the code. Every showing counts, so Back and Continue again count twice. */
export function phoneHandoffShown(analytics: Analytics): void {
  analytics.fireOnboardingEvent("onboarding_phone_handoff_shown", { os: os() })
}

/** One of the panel's controls was tapped. Every tap counts; scanning the code sends nothing. */
export function phoneHandoffTapped(analytics: Analytics, control: PhoneHandoffControl): void {
  analytics.fireOnboardingEvent("onboarding_phone_handoff_exit", { os: os(), control })
}
