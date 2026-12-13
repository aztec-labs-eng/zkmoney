import { Spinner, TextLink } from "@obsidion/web-ds"
import { tagError } from "@obsidion/wallet-features/registration/tagError"
import { nameIsUnavailable, normalizeTag, type NameAvailability } from "@obsidion/front-core"
import { fmt } from "../../../lib/fmt"
import copy from "@obsidion/wallet-features/registration/TagAvailabilityNotes/TagAvailabilityNotes.copy"

export type InviteNotice = { kind: "taken"; handle: string } | { kind: "error"; message: string }

/** Where the docs explain reserved names and how a matching X handle claims one. */
const RESERVED_NAMES_URL = "https://docs.zk.money/docs/get-started"

/**
 * What the tag field says under itself: the shape error, the availability answer, a claim-status
 * failure or an already-claimed handle. Shared by the invitation page and the choose-tag step.
 */
export function TagAvailabilityNotes({
  typed,
  valid,
  shapeShown = typed !== "",
  availability,
  checking,
  resuming,
  allowBlocked = false,
  grantUnverified = false,
  grantBound = false,
  notice,
  onLogIn,
}: {
  typed: string
  valid: boolean
  /** Whether a malformed tag says why; by default whenever something is typed. */
  shapeShown?: boolean
  availability: NameAvailability
  checking: boolean
  resuming: boolean
  allowBlocked?: boolean
  grantUnverified?: boolean
  grantBound?: boolean
  notice?: InviteNotice
  onLogIn?: () => void
}) {
  const blocked = availability === "blocked" || availability === "blocked-reserved"
  const reserved = availability === "reserved" || availability === "blocked-reserved"
  const taken = nameIsUnavailable(availability, { resuming, allowBlocked })
  return (
    <>
      {checking && (
        <p className="ww-invite__checking">
          <Spinner size={14} />
          {copy.checking}
        </p>
      )}
      {shapeShown && !valid && !notice && (
        <p className="ww-invite__error" role="alert">
          {tagError(typed, normalizeTag(typed))}
        </p>
      )}
      {!notice && grantBound && <p className="ww-invite__checking">{copy.grantBound}</p>}
      {!notice && taken && !grantBound && (
        <p className="ww-invite__error" role="alert">
          {reserved && (!blocked || allowBlocked) ? (
            fmt(copy.beingClaimed, { tag: typed })
          ) : (
            <>
              {fmt(copy.reserved, { tag: typed })}{" "}
              <TextLink href={RESERVED_NAMES_URL} inline>
                {copy.learnMore}
              </TextLink>
            </>
          )}
        </p>
      )}
      {!notice && grantUnverified && (
        <p className="ww-invite__error" role="alert">
          {copy.grantUnverified}
        </p>
      )}
      {!notice && resuming && reserved && !taken && (
        <p className="ww-invite__checking">{fmt(copy.reservedResume, { tag: typed })}</p>
      )}
      {!notice && availability === "available" && !grantBound && (
        <p className="ww-invite__ok">{fmt(copy.available, { tag: typed })}</p>
      )}
      {notice?.kind === "error" && (
        <p className="ww-invite__error" role="alert">
          {notice.message}
        </p>
      )}
      {notice?.kind === "taken" && (
        <p className="ww-invite__error" role="alert">
          {fmt(copy.taken, { tag: notice.handle })}
          {onLogIn && (
            <>
              {" "}
              {copy.yours}{" "}
              <TextLink onClick={onLogIn} inline>
                {copy.logIn}
              </TextLink>
              {copy.period}
            </>
          )}
        </p>
      )}
    </>
  )
}
