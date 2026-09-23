/**
 * Where the withdrawal is going, picked before the address is typed. The list is whatever
 * `WITHDRAW_SHORTCUTS` holds, so a new destination appears here by being declared. It sits in the
 * form's own field stack, and stays one line per destination so the CTA below it keeps its place.
 */
import { WITHDRAW_SHORTCUTS, type WithdrawShortcut } from "./withdrawShortcuts"

export function WithdrawDestinationPicker({
  value,
  onChange,
}: {
  value: string
  onChange: (shortcut: WithdrawShortcut) => void
}) {
  return (
    <div className="ww-withdraw__field">
      <span id="ww-dest-label">Where to?</span>
      <div className="ww-withdraw__dest" role="radiogroup" aria-labelledby="ww-dest-label">
        {WITHDRAW_SHORTCUTS.map((shortcut) => {
          const selected = shortcut.id === value
          return (
            <button
              key={shortcut.id}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={shortcut.comingSoon}
              className="zkm-btn-reset zkm-pressable ww-withdraw__dest-row"
              onClick={() => onChange(shortcut)}
            >
              <span className="ww-withdraw__dest-mark" aria-hidden="true" />
              <b>{shortcut.name}</b>
              <span className="ww-withdraw__dest-tag">{shortcut.tagline}</span>
              {shortcut.comingSoon && <span className="ww-withdraw__dest-soon">Soon</span>}
            </button>
          )
        })}
      </div>
    </div>
  )
}
