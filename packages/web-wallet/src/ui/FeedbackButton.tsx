import { useState } from "react"
import { Icon } from "@obsidion/web-ds"

import { deviceStorage } from "../platform/storage/rollupStorage"
import { FeedbackModal, SurveyModal } from "./FeedbackModals"

export const SURVEY_DONE_KEY = "webwallet.survey-2026-11"

const surveyDone = () => deviceStorage.getItem(SURVEY_DONE_KEY) === "true"

/** Sidebar "Give feedback" card. */
export function FeedbackButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="zkm-btn-reset ww-feedback-button" onClick={onClick}>
      <span className="ww-feedback-button__icon" aria-hidden>
        <Icon name="chat-bubble" size={16} color="#fff" />
      </span>
      <span>Give feedback</span>
    </button>
  )
}

/** The user survey until it is sent, then the feedback sheet. */
export function FeedbackSheet({ tag, onClose }: { tag?: string; onClose: () => void }) {
  // Fixed on open, so the survey's thank-you is not swapped for the feedback sheet.
  const [survey] = useState(() => !surveyDone())
  return survey ? (
    <SurveyModal
      tag={tag}
      onClose={onClose}
      onSent={() => deviceStorage.setItem(SURVEY_DONE_KEY, "true")}
    />
  ) : (
    <FeedbackModal onClose={onClose} />
  )
}
