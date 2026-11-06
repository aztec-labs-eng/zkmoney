import type { ReactNode } from "react"
import type { DesktopTorSetting } from "../state"
import copy from "./TorSetting.copy"
import styles from "./TorSetting.module.css"

/**
 * The launcher's Tor setting. It applies at the next launch, so saving a change restarts the app.
 * When an environment variable sets Tor (`envWarning`), the box is locked and shows no pending
 * change.
 */
export function TorSetting({
  tor,
  checked,
  disabled,
  onChange,
  envWarning,
}: {
  tor: DesktopTorSetting
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
  envWarning?: ReactNode
}) {
  const state = tor.running ? copy.state[tor.state ?? "connected"] : copy.state.off
  const pending =
    envWarning || checked === tor.running ? undefined : checked ? copy.pendingOn : copy.pendingOff
  return (
    <section className={styles.section} data-testid="dsettings-tor">
      <h2>{copy.title}</h2>
      <p className="ww-dsettings__hint">{copy.intro}</p>
      <label className="ww-dsettings__switch">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled || Boolean(envWarning)}
          onChange={(e) => onChange(e.target.checked)}
        />
        {copy.toggle}
      </label>
      <p className="ww-dsettings__hint" role="status" data-testid="dsettings-tor-state">
        {state}
        {pending && ` ${pending}`}
      </p>
      <ul className={`ww-dsettings__hint ${styles.list}`}>
        {copy.changes.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p
        className="ww-dsettings__hint ww-dsettings__hint--warn"
        data-testid="dsettings-tor-outside"
      >
        {copy.outside}
      </p>
      {envWarning}
    </section>
  )
}
