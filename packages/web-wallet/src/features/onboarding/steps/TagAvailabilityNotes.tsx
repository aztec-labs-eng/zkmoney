import { Spinner } from "@obsidion/web-ds"
import { tagError } from "../tagError"
import type { NameAvailability } from "../nameAvailability"

export type InviteNotice = { kind: "taken"; handle: string } | { kind: "error"; message: string }

/**
 * What the tag field says under itself: the shape error, the availability answer, a claim-status
 * failure or an already-claimed handle. Shared by the invitation page and the choose-tag step.
 */
export function TagAvailabilityNotes({
  typed,
  valid,
  availability,
  checking,
  resuming,
  notice,
  onLogIn,
}: {
  typed: string
  valid: boolean
  availability: NameAvailability
  checking: boolean
  resuming: boolean
  notice?: InviteNotice
  onLogIn?: () => void
}) {
  const taken = availability === "blocked" || (availability === "reserved" && !resuming)
  return (
    <>
      {checking && (
        <p className="ww-invite__checking">
          <Spinner size={14} />
          Checking availability…
        </p>
      )}
      {typed && !valid && !notice && (
        <p className="ww-invite__error" role="alert">
          {tagError(typed)}
        </p>
      )}
      {!notice && taken && (
        <p className="ww-invite__error" role="alert">
          {availability === "reserved"
            ? `@${typed} is being claimed by someone else.`
            : `@${typed} isn't available.`}
        </p>
      )}
      {!notice && resuming && availability === "reserved" && (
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
}
