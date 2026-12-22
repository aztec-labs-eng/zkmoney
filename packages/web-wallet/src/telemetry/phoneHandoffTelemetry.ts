import { currentUserAgentInfoSync } from "@obsidion/passkey-web"
import type { Analytics } from "../lib/analytics"

export type PhoneHandoffControl = "copy_link" | "back"

const os = () => currentUserAgentInfoSync().osFamily

export function phoneHandoffShown(analytics: Analytics): void {
  analytics.fireOnboardingEvent("onboarding_phone_handoff_shown", { os: os() })
}

export function phoneHandoffTapped(analytics: Analytics, control: PhoneHandoffControl): void {
  analytics.fireOnboardingEvent("onboarding_phone_handoff_exit", { os: os(), control })
}
