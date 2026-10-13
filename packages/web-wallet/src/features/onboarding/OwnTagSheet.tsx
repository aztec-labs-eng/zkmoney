import { useState } from "react"
import { normalizeTag } from "@obsidion/front-core"
import { GradientText, Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import { useNameAvailability } from "./nameAvailability"
import { TagAvailabilityNotes } from "./steps/TagAvailabilityNotes"

/** Signup's own-tag pick, before any account exists: the name goes to the passkey. */
export function OwnTagSheet(props: {
  onBack: () => void
  onClose: () => void
  onPick: (name: string) => Promise<void>
  onLogIn: () => void
  /** A verified past user: the pick is free. */
  free?: boolean
}) {
  const [typed, setTyped] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const name = normalizeTag(typed)
  const { status, checking } = useNameAvailability(typed, name !== null)
  const available = name !== null && !checking && status === "available"
  return (
    <Modal
      variant="bare"
      className="ww-deposit-warning ww-deposit-sheet ww-pick-tag"
      label="Choose your zk.money @tag"
      onClose={props.onClose}
    >
      <div className="ww-deposit-warning__back">
        <TopNavIconButton icon="chevron-left" ariaLabel="Back" onClick={props.onBack} />
      </div>
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={props.onClose} />
      </div>
      <span className="ww-pick-tag__icon">
        <Icon name="user-search" size={32} color="#fff" />
      </span>
      <GradientText size={24} weight={700}>
        Choose your
        <br />
        zk.money @tag
      </GradientText>
      <label className="ww-choose-name__name">
        <span className="ww-invite-field__label">Your tag</span>
        <span className="ww-invite-field__input ww-choose-name__field">
          <span>@</span>
          <input
            aria-label="Your tag"
            placeholder="tag"
            value={typed}
            autoFocus
            onChange={(e) => setTyped(e.target.value.replace(/^@/, "").toLowerCase())}
          />
          {available && <Icon name="check-circle" size={16} color="var(--accent-green)" />}
          <span>.zk.money</span>
        </span>
        {available ? (
          <p className="ww-choose-name__ok">Tag available</p>
        ) : (
          <TagAvailabilityNotes
            typed={typed}
            valid={name !== null}
            availability={status}
            checking={checking}
            resuming={false}
          />
        )}
        {props.free && <p className="ww-choose-name__label">Free, as a past zk.money user.</p>}
        {error && (
          <p className="ww-invite__error" role="alert">
            {error}
          </p>
        )}
      </label>
      <PrimaryGradientButton
        title="Sign up with passkey"
        testId="own-tag-sign-up"
        isDisabled={!available}
        isLoading={busy}
        onClick={async () => {
          if (!available || busy) return
          setBusy(true)
          setError(undefined)
          try {
            await props.onPick(name)
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e))
          } finally {
            setBusy(false)
          }
        }}
      />
      <p className="ww-invite-modal-foot">
        Already have an account?{" "}
        <button type="button" className="zkm-btn-reset ww-invite__link" onClick={props.onLogIn}>
          Sign in
        </button>
      </p>
    </Modal>
  )
}
