/**
 * "Select withdrawal method" — the step before the form. Each card says what the method does and
 * what it costs in privacy, so the choice is made on that basis rather than on convenience alone.
 * The list is whatever `WITHDRAW_SHORTCUTS` holds: a new method appears here by being declared.
 */
import { Icon } from "@obsidion/web-ds"
import { usdFigure } from "../../ui/format"
import { WITHDRAW_SHORTCUTS, type WithdrawShortcut } from "./withdrawShortcuts"

export function WithdrawMethodPicker({
  onPick,
  fee,
}: {
  onPick: (shortcut: WithdrawShortcut) => void
  /** The direct route's fee, display units. The line goes unpriced rather than guessing. */
  fee?: string
}) {
  return (
    <div className="ww-method">
      <h1 className="ww-method__title">Select withdrawal method</h1>
      <hr className="ww-divider" />
      <div className="ww-method__list">
        {WITHDRAW_SHORTCUTS.map((shortcut) => (
          <button
            key={shortcut.id}
            type="button"
            disabled={shortcut.comingSoon}
            className={[
              "zkm-btn-reset zkm-pressable ww-method__card",
              // The method the product recommends leads the list and says so; position alone is
              // not what makes it the recommendation.
              shortcut.badges?.some((b) => b.tone === "recommended") && "ww-method__card--lead",
            ]
              .filter(Boolean)
              .join(" ")}
            onClick={() => onPick(shortcut)}
          >
            <span
              className={["ww-method__icon", shortcut.iconPlain && "ww-method__icon--plain"]
                .filter(Boolean)
                .join(" ")}
            >
              <img src={shortcut.icon} alt="" width={24} height={24} />
            </span>
            <span className="ww-method__text">
              <span className="ww-method__info">
                <b>{shortcut.name}</b>
                <span className="ww-method__desc">
                  {shortcut.description.map((line) => (
                    <span key={line}>{line}</span>
                  ))}
                </span>
              </span>
              {shortcut.badges && (
                <span className="ww-method__badges">
                  {shortcut.badges.map((badge) => (
                    <span
                      key={badge.label}
                      className={`ww-method__badge ww-method__badge--${badge.tone}`}
                    >
                      {badge.label}
                    </span>
                  ))}
                </span>
              )}
            </span>
            <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
          </button>
        ))}
      </div>
      <p className="ww-method__footer">
        {fee ? `A withdrawal fee of ${usdFigure(fee)} applies.` : "A withdrawal fee applies."}
      </p>
    </div>
  )
}
