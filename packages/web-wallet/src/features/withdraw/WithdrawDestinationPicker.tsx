/**
 * Where the withdrawal is going, picked before the address is typed. The list is whatever
 * `WITHDRAW_SHORTCUTS` holds, so a new destination appears here by being declared.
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
    <div className="ww-withdraw__dest" role="radiogroup" aria-label="Withdrawal destination">
      <span className="ww-withdraw__dest-title">Where to?</span>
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
            <span className="ww-withdraw__dest-text">
              <b>{shortcut.name}</b>
              <span>{shortcut.tagline}</span>
            </span>
            {shortcut.comingSoon && <span className="ww-withdraw__dest-soon">Soon</span>}
          </button>
        )
      })}
    </div>
  )
}
