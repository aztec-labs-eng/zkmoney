import { IconCircle, SettingsRow } from "@obsidion/web-ds"
import copy from "./KeyboardHandBack.copy"

/** Opens the keyboard's app with its keys, once its key is on the account. */
export function KeyboardHandBack({ href, onOpen }: { href: string; onOpen: () => void }) {
  return (
    <section className="ww-contacts__section" data-testid="keyboard-hand-back">
      <span className="ww-contacts__label">{copy.label}</span>
      <div className="ww-contacts__group">
        <SettingsRow
          leading={<IconCircle name="key" />}
          label={copy.open}
          description={copy.ready}
          onClick={() => {
            onOpen()
            window.location.assign(href)
          }}
        />
      </div>
    </section>
  )
}

/** Under the add while the keyboard's backup is under way. */
export const KeyboardWaiting = () => <p className="ww-sheet__note">{copy.waiting}</p>
