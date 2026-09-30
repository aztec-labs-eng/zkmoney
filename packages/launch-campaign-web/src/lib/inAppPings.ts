import { currentAppDropsOpenLink, currentUserAgentInfoSync } from "@obsidion/passkey-web"
import {
  type InAppCardControl,
  type InAppCardProps,
  type InAppCardWhen,
  ping,
  pingOncePerVisit,
} from "./metrics"

/**
 * The card's own props. The card is only ever shown on a phone, so any OS but iOS is read as
 * Android; X's app is the one that drops the Open in browser link, which is what names it.
 */
function cardProps(when: InAppCardWhen): InAppCardProps {
  const ios = currentUserAgentInfoSync().osFamily === "ios"
  const xApp = currentAppDropsOpenLink()
  if (ios) return { when, in_app: xApp ? "ios_x" : "ios_other" }
  return { when, in_app: xApp ? "android_x" : "android_other" }
}

/** The card showed. Once per page load per `when`: a re-render or a reopened sheet adds nothing. */
export function inAppCardShown(when: InAppCardWhen): void {
  pingOncePerVisit("campaign_in_app_shown", cardProps(when), when)
}

/** One of the card's controls was tapped. Every tap counts; a tap is not a departure. */
export function inAppCardTapped(when: InAppCardWhen, control: InAppCardControl): void {
  ping("campaign_in_app_exit", { ...cardProps(when), control })
}
