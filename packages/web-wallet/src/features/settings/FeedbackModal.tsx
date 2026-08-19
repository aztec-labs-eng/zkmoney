import { useState } from "react"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { FormError, FormModal } from "./FormModal"
import { TextAreaField } from "./settingsRows"
import { REPORT_TEXT_MAX, submitFeedback, type FeedbackRating } from "./submit"

function RatingButton(props: {
  rating: FeedbackRating
  label: string
  icon: string
  selected: boolean
  onSelect: (rating: FeedbackRating) => void
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.selected}
      className={`zkm-btn-reset zkm-pressable ww-rating-btn${
        props.selected ? " ww-rating-btn--selected" : ""
      }`}
      onClick={() => props.onSelect(props.rating)}
    >
      <Icon name={props.icon} size={18} />
      {props.label}
    </button>
  )
}

/** Feedback form over Settings: Good/Bad single-choice + optional free text; either enables Send. */
export function FeedbackModal(props: { onClose: () => void; onSubmitted: () => void }) {
  const [rating, setRating] = useState<FeedbackRating | null>(null)
  const [comment, setComment] = useState("")
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  const valid = rating !== null || comment.trim() !== ""

  const send = async () => {
    setBusy(true)
    setFailed(false)
    const ok = await submitFeedback({ rating, comment })
    setBusy(false)
    if (ok) props.onSubmitted()
    else setFailed(true)
  }

  return (
    <FormModal title="Help us improve zk.money" onClose={props.onClose}>
      <div className="ww-settings-form__body">
        <div className="ww-rating-group" role="radiogroup" aria-label="How do you find the wallet?">
          <span className="zkm-field__label">How do you find the wallet?</span>
          <div className="ww-rating-group__options">
            <RatingButton
              rating="good"
              label="Good"
              icon="thumbs-up"
              selected={rating === "good"}
              onSelect={setRating}
            />
            <RatingButton
              rating="bad"
              label="Bad"
              icon="thumbs-down"
              selected={rating === "bad"}
              onSelect={setRating}
            />
          </div>
        </div>
        <TextAreaField
          label="Anything else you'd like to share?"
          value={comment}
          onChange={setComment}
          placeholder="e.g. Request a feature"
          maxLength={REPORT_TEXT_MAX}
        />
        {failed && (
          <FormError>Couldn't send your feedback. Check your connection and try again.</FormError>
        )}
        <PrimaryGradientButton
          title="Send feedback"
          isDisabled={!valid}
          isLoading={busy}
          onClick={() => void send()}
        />
      </div>
    </FormModal>
  )
}
