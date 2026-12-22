import { currentAppDropsOpenLink, currentUserAgentInfoSync } from "@obsidion/passkey-web"
import type { Analytics } from "../lib/analytics"

export const IN_APP_CARD_SCREENS = ["enter", "onboarding"] as const
export type InAppCardScreen = (typeof IN_APP_CARD_SCREENS)[number]

export type InAppCardWhen = "up_front" | "after_miss"
export type InAppCardControl = "open_link" | "copy_link" | "update_link"
export type InAppBrowser = "ios_x" | "ios_other" | "android_x" | "android_other"

export interface InAppCardContext {
  when: InAppCardWhen
  screen: InAppCardScreen
}

export function inAppCardScreen(reportContext: string): InAppCardScreen | undefined {
  return (IN_APP_CARD_SCREENS as readonly string[]).includes(reportContext)
    ? (reportContext as InAppCardScreen)
    : undefined
}

export function currentInAppBrowser(): InAppBrowser {
  const ios = currentUserAgentInfoSync().osFamily === "ios"
  const x = currentAppDropsOpenLink()
  if (ios) return x ? "ios_x" : "ios_other"
  return x ? "android_x" : "android_other"
}

export function inAppCardShown(analytics: Analytics, context: InAppCardContext): void {
  if (!analytics.firstInPage(`in_app_shown:${context.when}`)) return
  analytics.fireOnboardingEvent("onboarding_in_app_shown", {
    when: context.when,
    screen: context.screen,
    in_app: currentInAppBrowser(),
  })
}

export function inAppCardTapped(
  analytics: Analytics,
  context: InAppCardContext,
  control: InAppCardControl,
): void {
  analytics.fireOnboardingEvent("onboarding_in_app_exit", {
    when: context.when,
    screen: context.screen,
    in_app: currentInAppBrowser(),
    control,
  })
}
