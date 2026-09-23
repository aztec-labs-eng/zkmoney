import { useState, type ReactNode } from "react"
import { Icon, PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import { normalizeTag } from "@obsidion/front-core"
import { tagError } from "../tagError"
import { useNameAvailability } from "../nameAvailability"

export type InviteNotice = { kind: "taken"; handle: string } | { kind: "error"; message: string }

/**
 * Invitation page content (ULT-667): heading, the joined handle input +
 * "Activate account" control with the valid-handle check, the error states, and
 * the log-in footer for returning users.
 *
 * With `header` it switches to the landing layout: that content sits where the
 * heading would, above a stacked "Your tag" field and a full-width CTA. Both
 * layouts run the same handle check and hand the same handle to `onUnlock`.
 */
export function InvitationStep({
  initialHandle,
  busy,
  notice,
  header,
  checkAvailability = false,
  allowBlocked = false,
  resuming = false,
  onUnlock,
  onLogIn,
  onCancelSignIn,
}: {
  initialHandle?: string
  busy: boolean
  /** A claim-status failure or an already-claimed handle; renders under the input. */
  notice?: InviteNotice
  /** Landing-layout content above the field — the paylink summary on /link. */
  header?: ReactNode
  /** Probe account-service for the typed tag. Off where the step renders as inert chrome. */
  checkAvailability?: boolean
  /** A route grant may pass the blocklist; it never bypasses a live reservation. */
  allowBlocked?: boolean
  /**
   * The user is picking a signup back up rather than starting one, so an existing reservation is
   * no longer a reason to stop them: it may well be their own, and only the claim server can say.
   */
  resuming?: boolean
  onUnlock: (handle: string) => void
  /** Returning-user footer link; omitted on the post-passkey "type your handle" pass. */
  onLogIn?: () => void
  /** Abandons whatever made this step busy. */
  onCancelSignIn: () => void
}) {
  const [typed, setTyped] = useState(normalizeTag(initialHandle ?? "") ?? "")
  const valid = normalizeTag(typed) !== null
  const { status: availability, checking } = useNameAvailability(typed, checkAvailability)
  // The probe answers anonymously: it knows a name is held, never by whom. Resuming, that is not
  // enough to refuse. A blocklisted name is refused unless the route carries a grant for it.
  const blocked = availability === "blocked" || availability === "blocked-reserved"
  const reserved = availability === "reserved" || availability === "blocked-reserved"
  const taken = (blocked && !allowBlocked) || (reserved && !resuming)
  const submittable = valid && !taken && !checking
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (submittable && !busy) onUnlock(typed)
  }
  const errors = (
    <>
      {typed && !valid && !notice && (
        <p className="ww-invite__error" role="alert">
          {tagError(typed)}
        </p>
      )}
      {!notice && taken && (
        <p className="ww-invite__error" role="alert">
          {reserved && (!blocked || allowBlocked)
            ? `@${typed} is being claimed by someone else.`
            : `@${typed} isn't available.`}
        </p>
      )}
      {!notice && resuming && reserved && !taken && (
        <p className="ww-invite__checking">
          @{typed} is reserved. Continue with your passkey to pick it back up.
        </p>
      )}
      {!notice && availability === "available" && (
        <p className="ww-invite__ok">@{typed} is available.</p>
      )}
      {notice?.kind === "error" && (
        <p className="ww-invite__error" role="alert">
          {notice.message}
        </p>
      )}
      {notice?.kind === "taken" && (
        <p className="ww-invite__error" role="alert">
          @{notice.handle} has already been claimed.
          {onLogIn && (
            <>
              {" "}
              If it's yours,{" "}
              <button type="button" className="zkm-btn-reset ww-invite__link" onClick={onLogIn}>
                log in with your passkey
              </button>
              .
            </>
          )}
        </p>
      )}
    </>
  )

  if (header) {
    return (
      <form className="ww-invite__content ww-invite__content--landing" onSubmit={submit}>
        {header}
        <label className="ww-invite-field">
          <span className="ww-invite-field__label">Your tag</span>
          <span className="ww-invite-field__input">
            <span>@</span>
            <input
              aria-label="Your tag"
              placeholder="tag"
              value={typed}
              autoFocus={!initialHandle}
              onChange={(e) => setTyped(e.target.value.replace(/^@/, "").toLowerCase())}
              disabled={busy}
            />
            <span>.zk.money</span>
          </span>
        </label>
        {checking && (
          <p className="ww-invite__checking">
            <Spinner size={14} />
            Checking availability…
          </p>
        )}
        {errors}
        <PrimaryGradientButton
          title="Create account"
          isDisabled={!submittable}
          isLoading={busy}
          onClick={() => submittable && !busy && onUnlock(typed)}
        />
        {busy && (
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-invite-cancel"
            onClick={onCancelSignIn}
          >
            Cancel sign-in
          </button>
        )}
        {onLogIn && (
          <p className="ww-invite-modal-foot">
            Already have an account?{" "}
            <button type="button" className="zkm-btn-reset ww-invite__link" onClick={onLogIn}>
              Show passkeys
            </button>
          </p>
        )}
      </form>
    )
  }

  return (
    <div className="ww-invite__content">
      <h1 className="ww-invite__title">You're in!</h1>
      <p className="ww-invite__subtitle">
        {valid ? "Start interacting with zk.money" : "Create your zk.money account"}
      </p>
      <form className="ww-invite__inputrow" onSubmit={submit}>
        <input
          className="ww-invite__input"
          aria-label="Your handle"
          placeholder="Your handle"
          value={typed}
          autoFocus={!initialHandle}
          onChange={(e) => setTyped(e.target.value.replace(/^@/, "").toLowerCase())}
          disabled={busy}
        />
        {checking ? (
          <span className="ww-invite__check">
            <Spinner size={18} />
          </span>
        ) : (
          submittable && (
            <span className="ww-invite__check" data-testid="handle-valid-check">
              <Icon name="check-circle" size={18} color="var(--accent-green)" />
            </span>
          )
        )}
        <button
          type="submit"
          data-testid="unlock-access"
          className="ww-invite__unlock"
          disabled={!submittable || busy}
        >
          {busy ? <Spinner size={14} color="#fff" /> : <>Activate account &rarr;</>}
        </button>
      </form>
      {errors}
      {busy && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-cancel"
          onClick={onCancelSignIn}
        >
          Cancel sign-in
        </button>
      )}
      {onLogIn && (
        <p className="ww-invite__footer">
          Already have an account,{" "}
          <button type="button" className="zkm-btn-reset ww-invite__link" onClick={onLogIn}>
            Log in
          </button>
        </p>
      )}
    </div>
  )
}
