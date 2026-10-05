import { currentUserAgentInfoSync } from "@obsidion/passkey-web"
import { type CloseAnswer, type PhoneHelpControl, type PhoneHelpProps, ping } from "./metrics"

/** What a laptop help card knows about the close that brought it up. */
export type PhoneHelpCard = Omit<PhoneHelpProps, "os">

const props = (card: PhoneHelpCard): PhoneHelpProps => ({
  ...card,
  os: currentUserAgentInfoSync().osFamily,
})

/** The card showed. Every show counts: each follows one close. */
export function phoneHelpShown(card: PhoneHelpCard): void {
  ping("campaign_phone_help_shown", props(card))
}

/** One of the card's controls was tapped. */
export function phoneHelpTapped(card: PhoneHelpCard, control: PhoneHelpControl): void {
  ping("campaign_phone_help_exit", { ...props(card), control })
}

/** Set on the first answer and kept for the page load, so a later card asks no more. */
let answered = false

export const phoneHelpAnswered = (): boolean => answered

/** The one-tap answer to "What happened?"; only the page load's first is sent. */
export function phoneHelpAnswer(card: PhoneHelpCard, answer: CloseAnswer): void {
  if (answered) return
  answered = true
  ping("campaign_phone_help_answer", { ...props(card), close_answer: answer })
}

/** Test hook: the answer counts once per page load, so tests reset it between cases. */
export function resetPhoneHelpForTests(): void {
  answered = false
}
