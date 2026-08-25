import { useState } from "react"
import { Icon, Spinner } from "@obsidion/web-ds"
import { isValidTag, TAG_FORMAT_HINT } from "@obsidion/front-core"

export type InviteNotice = { kind: "taken"; handle: string } | { kind: "error"; message: string }

/**
 * Invitation page content (ULT-667): heading, the joined handle input +
 * "Unlock access" control with the valid-handle check, the error states, and
 * the log-in footer for returning users.
 */
export function InvitationStep({
  initialHandle,
  busy,
  notice,
  onUnlock,
  onLogIn,
  onCancelSignIn,
  onSkipName,
}: {
  initialHandle?: string
  busy: boolean
  /** A claim-status failure or an already-claimed handle; renders under the input. */
  notice?: InviteNotice
  onUnlock: (handle: string) => void
  /** Returning-user footer link; omitted on the post-passkey "type your handle" pass. */
  onLogIn?: () => void
  /** Abandons whatever made this step busy. */
  onCancelSignIn: () => void
  /** Nameless entry: create the account with no name and register one later from Home. */
  onSkipName?: () => void
}) {
  const [typed, setTyped] = useState(initialHandle ?? "")
  const valid = isValidTag(typed)
  return (
    <div className="ww-invite__content">
      <h1 className="ww-invite__title">You're in!</h1>
      <p className="ww-invite__subtitle">
        {valid ? "Start interacting with zk.money" : "Create your zk.money account"}
      </p>
      <form
        className="ww-invite__inputrow"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid && !busy) onUnlock(typed)
        }}
      >
        <input
          className="ww-invite__input"
          aria-label="Your handle"
          placeholder="Your handle"
          value={typed}
          autoFocus={!initialHandle}
          onChange={(e) => setTyped(e.target.value.replace(/^@/, ""))}
          disabled={busy}
        />
        {valid && (
          <span className="ww-invite__check" data-testid="handle-valid-check">
            <Icon name="check-circle" size={18} color="var(--accent-green)" />
          </span>
        )}
        <button type="submit" className="ww-invite__unlock" disabled={!valid || busy}>
          {busy ? <Spinner size={14} color="#fff" /> : <>Unlock access &rarr;</>}
        </button>
      </form>
      {typed && !valid && !notice && (
        <p className="ww-invite__error" role="alert">
          That handle can't be used — {TAG_FORMAT_HINT.toLowerCase()}.
        </p>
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
          I already have an account{" "}
          <button type="button" className="zkm-btn-reset ww-invite__link" onClick={onLogIn}>
            Log in
          </button>
        </p>
      )}
      {onSkipName && (
        <p className="ww-invite__footer">
          Not ready to pick a name?{" "}
          <button
            type="button"
            className="zkm-btn-reset ww-invite__link"
            onClick={onSkipName}
            disabled={busy}
          >
            Enter without one
          </button>
        </p>
      )}
    </div>
  )
}
