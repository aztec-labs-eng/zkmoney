import { IconCircle, SettingsRow } from "@obsidion/web-ds"
import copy from "./KeyboardHandBack.copy"

/** Hands the keyboard its keys, once its key is on the account: over XMTP, or by opening its app. */
export function KeyboardHandBack({
  overXmtp,
  state,
  onOpen,
}: {
  overXmtp: boolean
  state?: "sending" | "failed"
  onOpen: () => void
}) {
  const description =
    state === "sending" ? copy.sending : state === "failed" ? copy.failed : overXmtp ? copy.sent : copy.ready
  return (
    <section className="ww-contacts__section" data-testid="keyboard-hand-back">
      <span className="ww-contacts__label">{copy.label}</span>
      <div className="ww-contacts__group">
        <SettingsRow
          leading={<IconCircle name="key" />}
          label={overXmtp ? copy.send : copy.open}
          description={description}
          disabled={state === "sending"}
          onClick={onOpen}
        />
      </div>
    </section>
  )
}

/** Under the add while the keyboard's backup is under way. */
export const KeyboardWaiting = () => <p className="ww-sheet__note">{copy.waiting}</p>
