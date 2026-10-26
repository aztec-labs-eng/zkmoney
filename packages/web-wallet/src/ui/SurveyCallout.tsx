import { useState, useSyncExternalStore } from "react"
import { Icon } from "@obsidion/web-ds"

import { deviceStorage } from "../platform/storage/rollupStorage"
import { SurveyModal } from "./FeedbackModals"

export const SURVEY_DONE_KEY = "webwallet.survey-2026-11"

const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function markDone(): void {
  deviceStorage.setItem(SURVEY_DONE_KEY, "true")
  for (const listener of [...listeners]) listener()
}

/** Floating Home bubble that opens the user survey; gone for good once answered or dismissed. */
export function SurveyCallout({ tag }: { tag?: string }) {
  const done = useSyncExternalStore(
    subscribe,
    () => deviceStorage.getItem(SURVEY_DONE_KEY) === "true",
  )
  const [open, setOpen] = useState(false)

  return (
    <>
      {!done && !open && (
        <div className="ww-survey-callout">
          <button
            type="button"
            className="zkm-btn-reset ww-survey-callout__bubble"
            onClick={() => setOpen(true)}
          >
            <span className="ww-survey-callout__title">Got a minute? Get a tip.</span>
            <span className="ww-survey-callout__body">Tell us why you use zk.money.</span>
          </button>
          <button
            type="button"
            className="zkm-btn-reset ww-survey-callout__close"
            aria-label="Dismiss survey"
            onClick={markDone}
          >
            <Icon name="x" size={12} />
          </button>
          <button
            type="button"
            className="zkm-btn-reset ww-survey-callout__fab"
            aria-label="Open survey"
            onClick={() => setOpen(true)}
          >
            <Icon name="chat-bubble" size={24} color="#fff" />
          </button>
        </div>
      )}
      {open && <SurveyModal tag={tag} onClose={() => setOpen(false)} onSent={markDone} />}
    </>
  )
}
