import type { RemindState } from "./remind"

export const REMIND_TITLE: Record<RemindState, string> = {
  idle: "Remind",
  sending: "Remind",
  sent: "Reminder sent",
  failed: "Try again",
}
