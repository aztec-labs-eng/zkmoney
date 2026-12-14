import { type ReactNode, useState } from "react"
import { Icon, PrimaryGradientButton, Spinner, TextLink } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/onboarding/steps/InvitationStep/InvitationStep.copy"
import styles from "./InvitationStep.module.css"
import { tagSubmit, type TagField } from "@obsidion/front-core"
import {
  TagAvailabilityNotes,
  type InviteNotice,
} from "../../../registration/TagAvailabilityNotes/TagAvailabilityNotes"
import { TagFieldStatus } from "../../../registration/TagFieldStatus/TagFieldStatus"

export type { InviteNotice } from "../../../registration/TagAvailabilityNotes/TagAvailabilityNotes"

/**
 * Invitation page content (ULT-667): heading, the tag input + "Activate account" control with the
 * validity check, the error states, and the log-in footer for returning users.
 *
 * With `header` it switches to the landing layout: that content sits where the heading would,
 * above a stacked tag field and a full-width CTA. Both layouts run the same check and hand the
 * same tag to `onUnlock`.
 */
export function InvitationStep({
  tagField,
  onType,
  busy,
  notice,
  header,
  resuming = false,
  boundGrantOwner = false,
  onBoundGrant,
  onUnlock,
  onLogIn,
  onCancelSignIn,
}: {
  /** The tag field the signup flow keeps and probes. */
  tagField: TagField
  onType: (raw: string) => void
  busy: boolean
  /** A claim-status failure or an already-claimed handle; renders under the input. */
  notice?: InviteNotice
  /** Landing-layout content above the field — the paylink summary on /link. */
  header?: ReactNode
  /**
   * The user is picking a signup back up rather than starting one, so an existing reservation is
   * no longer a reason to stop them: it may well be their own, and only the claim server can say.
   */
  resuming?: boolean
  boundGrantOwner?: boolean
  onBoundGrant?: (handle: string) => void
  onUnlock: (handle: string) => void
  /** Returning-user footer link; omitted on the post-passkey "type your handle" pass. */
  onLogIn?: () => void
  /** Abandons whatever made this step busy. */
  onCancelSignIn: () => void
}) {
  const { typed, status: availability, checking } = tagField
  const offer = tagSubmit(tagField, { resuming, boundGrantOwner })
  const { valid, recoverBoundGrant, allowBlocked, grantUnverified, submittable } = offer
  const [explained, setExplained] = useState(false)
  // A tag that cannot be taken says why only when the button is tapped, so typing does not flash
  // errors: the button looks off but still takes the tap.
  const dimmed = !submittable && !busy && !checking
  const type = (raw: string) => {
    setExplained(false)
    onType(raw)
  }
  const activate = () => {
    if (dimmed) return setExplained(true)
    if (!submittable || busy) return
    if (recoverBoundGrant) onBoundGrant?.(typed)
    else onUnlock(typed)
  }
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    activate()
  }
  const errors = (
    <TagAvailabilityNotes
      typed={typed}
      valid={valid}
      explained={explained}
      availability={availability}
      resuming={resuming}
      allowBlocked={allowBlocked}
      grantUnverified={grantUnverified}
      grantBound={recoverBoundGrant}
      notice={notice}
      onLogIn={onLogIn}
    />
  )

  if (header) {
    return (
      <form
        className="ww-invite__content ww-invite__content--landing ww-invite__content--visitor"
        onSubmit={submit}
      >
        {header}
        <div className="ww-invite-field">
          <span className="ww-invite-field__label">{copy.tagLabel}</span>
          <label className="ww-invite-field__input zkm-field-focus">
            <span>{copy.at}</span>
            <input
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              data-testid="invite-tag-field"
              aria-label={copy.tagLabel}
              placeholder={copy.tagPlaceholder}
              value={typed}
              autoFocus={!typed}
              onChange={(e) => type(e.target.value)}
              disabled={busy}
            />
            <TagFieldStatus checking={checking} ok={submittable} />
            <span>{copy.domain}</span>
          </label>
        </div>
        {errors}
        <PrimaryGradientButton
          title={recoverBoundGrant ? copy.continueWithPasskey : copy.createAccount}
          isDisabled={!submittable && !dimmed}
          isDimmed={dimmed}
          isLoading={busy}
          onClick={activate}
        />
        {busy && (
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-invite-cancel"
            onClick={onCancelSignIn}
          >
            {copy.cancelSignIn}
          </button>
        )}
        {onLogIn && (
          <p className="ww-invite-modal-foot">
            {copy.haveAccount}{" "}
            <TextLink onClick={onLogIn} inline>
              {copy.logIn}
            </TextLink>
          </p>
        )}
      </form>
    )
  }

  return (
    <div className="ww-invite__content">
      <h1 className="ww-invite__title">{copy.title}</h1>
      <p className="ww-invite__subtitle">{valid ? copy.startInteracting : copy.createYours}</p>
      <form className={`${styles.inputRow} zkm-field-focus`} onSubmit={submit}>
        <input
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          className={styles.input}
          data-testid="invite-tag-field"
          aria-label={copy.tagLabel}
          placeholder={copy.tagLabel}
          value={typed}
          autoFocus={!typed}
          onChange={(e) => type(e.target.value)}
          disabled={busy}
        />
        {checking ? (
          <span className={styles.check}>
            <Spinner size={18} />
          </span>
        ) : (
          submittable && (
            <span className={styles.check} data-testid="handle-valid-check">
              <Icon name="check-circle" size={18} color="var(--accent-green)" />
            </span>
          )
        )}
        <button
          type="submit"
          data-testid="unlock-access"
          className="ww-invite__unlock"
          disabled={busy || (!submittable && !dimmed)}
          aria-disabled={dimmed || undefined}
        >
          {busy ? (
            <Spinner size={14} color="#fff" />
          ) : recoverBoundGrant ? (
            copy.continueArrow
          ) : (
            copy.activateArrow
          )}
        </button>
      </form>
      <div className={styles.notes}>{errors}</div>
      {busy && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-cancel"
          onClick={onCancelSignIn}
        >
          {copy.cancelSignIn}
        </button>
      )}
      {onLogIn && (
        <p className="ww-invite__footer">
          {copy.haveAccount}{" "}
          <TextLink onClick={onLogIn} inline>
            {copy.logIn}
          </TextLink>
        </p>
      )}
    </div>
  )
}
