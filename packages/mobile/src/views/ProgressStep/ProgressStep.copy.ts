import type { StepState } from "./ProgressStep"

/** What VoiceOver hears after a step's words: where the step stands. Proposed copy, pending review. */
export const copy: Record<StepState, string> = {
  done: "Done",
  now: "In progress",
  next: "Not started",
}
