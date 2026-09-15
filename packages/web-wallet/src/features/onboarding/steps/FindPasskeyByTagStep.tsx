import { normalizeTag } from "@obsidion/front-core"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { tagError } from "../tagError"

/** What the L1 read said about a typed tag, shown under the field. */
export type ByTagNotice =
  | { kind: "notFound"; tag: string }
  | { kind: "staleRollup"; tag: string }
  | { kind: "lookupFailed"; tag: string }

function noticeText(notice: ByTagNotice): string {
  switch (notice.kind) {
    case "notFound":
      return `No account found for @${notice.tag}. Check the spelling. If you registered in the last few minutes, the deposit may not have landed yet: try again in a few minutes.`
    case "staleRollup":
      return `@${notice.tag} was registered on an earlier version of the network. Sign in on the device you registered on to move it.`
    case "lookupFailed":
      return "Couldn't reach the network."
  }
}

/**
 * Find my passkey by tag: the tag names the account whose passkey the wallet asks this device for
 * by credential id. The field submits on Enter; `busy` is the L1 read. With `found`, the field is
 * replaced by what was found and the pinned prompt opens on the "Sign in" tap, never on the tail
 * of the read.
 */
export function FindPasskeyByTagStep({
  tag,
  onTagChange,
  busy,
  notice,
  found,
  onLookup,
  onSignIn,
  onDifferentTag,
  onCancel,
}: {
  tag: string
  onTagChange: (tag: string) => void
  busy: boolean
  notice?: ByTagNotice
  /** The tag whose passkey the read found. */
  found?: string
  /** Called with the normalised tag. */
  onLookup: (tag: string) => void
  onSignIn: () => void
  onDifferentTag: () => void
  onCancel: () => void
}) {
  const normalised = normalizeTag(tag)
  const valid = normalised !== null
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (valid && !busy) onLookup(normalised)
  }
  const cancel = (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable ww-invite-pill"
      data-testid="by-tag-cancel"
      onClick={onCancel}
    >
      Cancel sign-in
    </button>
  )

  if (found !== undefined) {
    return (
      <div className="ww-invite-spinner" data-testid="by-tag-found">
        <h2 className="ww-passkey-refusal__title">Passkey found for @{found}</h2>
        <p className="ww-paylink-summary__caption">
          Sign in to ask this device for the passkey that registered @{found}.
        </p>
        <PrimaryGradientButton
          title="Sign in"
          testId="by-tag-sign-in"
          isLoading={busy}
          onClick={onSignIn}
        />
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-pill"
          data-testid="by-tag-different"
          disabled={busy}
          onClick={onDifferentTag}
        >
          Try a different tag
        </button>
        {cancel}
      </div>
    )
  }

  return (
    <form className="ww-invite-spinner" data-testid="by-tag-step" onSubmit={submit}>
      <h2 className="ww-passkey-refusal__title">Find my passkey by tag</h2>
      <p className="ww-paylink-summary__caption">
        Enter your tag. The wallet reads which passkey registered it and asks this device for that
        one.
      </p>
      <label className="ww-invite-field">
        <span className="ww-invite-field__label">Your tag</span>
        <span className="ww-invite-field__input">
          <span>@</span>
          <input
            aria-label="Your tag"
            placeholder="tag"
            value={tag}
            autoFocus={!tag}
            onChange={(e) => onTagChange(e.target.value.replace(/^@/, "").toLowerCase())}
            disabled={busy}
          />
          <span>.zk.money</span>
        </span>
      </label>
      {tag && !valid && !notice && (
        <p className="ww-invite__error" role="alert">
          {tagError(tag)}
        </p>
      )}
      {notice && (
        <p className="ww-invite__error" role="alert" data-testid={`by-tag-${notice.kind}`}>
          {noticeText(notice)}
        </p>
      )}
      {notice?.kind === "lookupFailed" ? (
        <PrimaryGradientButton
          title="Try again"
          testId="by-tag-lookup-retry"
          isLoading={busy}
          onClick={() => !busy && onLookup(notice.tag)}
        />
      ) : (
        <PrimaryGradientButton
          title="Find passkey"
          testId="by-tag-lookup"
          isDisabled={!valid}
          isLoading={busy}
          onClick={() => valid && !busy && onLookup(normalised)}
        />
      )}
      {cancel}
    </form>
  )
}
