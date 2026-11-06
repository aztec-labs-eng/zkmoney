import { useState, type ReactNode } from "react"
import type { DesktopTorSetting } from "../state"
import copy from "./TorSetting.copy"
import styles from "./TorSetting.module.css"
import {
  DEFAULT_TOR_PROXY,
  pendingTorChange,
  type TorChange,
  type TorTestResult,
} from "./torSettingRules"

const PENDING: Record<TorChange, string> = {
  on: copy.pendingOn,
  off: copy.pendingOff,
  proxy: copy.pendingProxy,
}

const RESULT: Record<TorTestResult | "testing", string> = {
  "testing": copy.testing,
  "reachable": copy.reachable,
  "unreachable": copy.unreachable,
  "bad-address": copy.badAddress,
  "no-answer": copy.noAnswer,
}

/**
 * The launcher's Tor proxy setting. It applies at the next launch, so saving a change restarts the
 * app. When an environment variable sets Tor (`envWarning`), the section is locked and shows no
 * pending change. `onTest` answers what testing the proxy at an address found.
 */
export function TorSetting({
  tor,
  checked,
  proxy,
  disabled,
  onChange,
  onProxyChange,
  onTest,
  envWarning,
}: {
  tor: DesktopTorSetting
  checked: boolean
  proxy: string
  disabled: boolean
  onChange: (checked: boolean) => void
  onProxyChange: (proxy: string) => void
  onTest: (proxy: string) => Promise<TorTestResult>
  envWarning?: ReactNode
}) {
  const [testResult, setTestResult] = useState<TorTestResult | "testing">()
  const address = proxy.trim() || DEFAULT_TOR_PROXY
  const state = tor.running ? copy.state[tor.state ?? "connected"] : copy.state.off
  const pending = envWarning ? undefined : pendingTorChange(checked, address, tor)
  const locked = disabled || Boolean(envWarning)

  const test = async () => {
    setTestResult("testing")
    setTestResult(await onTest(address))
  }

  return (
    <section className={styles.section} data-testid="dsettings-tor">
      <h2>{copy.title}</h2>
      <p className="ww-dsettings__hint">{copy.intro}</p>
      <label className="ww-dsettings__switch">
        <input
          type="checkbox"
          checked={checked}
          disabled={locked}
          onChange={(e) => onChange(e.target.checked)}
        />
        {copy.toggle}
      </label>
      <div className="ww-endpoints__field">
        <label htmlFor="tor-proxy">{copy.address}</label>
        <div className={styles.row}>
          <input
            id="tor-proxy"
            className="ww-endpoints__input"
            placeholder={copy.addressPlaceholder}
            value={proxy}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            disabled={locked}
            onChange={(e) => {
              onProxyChange(e.target.value)
              setTestResult(undefined)
            }}
          />
          <button
            type="button"
            className="zkm-btn-reset ww-dsettings__reset"
            data-testid="dsettings-tor-test"
            disabled={disabled || testResult === "testing"}
            onClick={() => void test()}
          >
            {copy.test}
          </button>
        </div>
        <p className="ww-dsettings__hint">{copy.addressHint}</p>
        {testResult && (
          <p
            className="ww-dsettings__hint"
            role="status"
            data-testid="dsettings-tor-test-result"
            data-result={testResult}
          >
            {RESULT[testResult]}
          </p>
        )}
      </div>
      <p
        className="ww-dsettings__hint"
        role="status"
        data-testid="dsettings-tor-state"
        data-pending={pending}
      >
        {state}
        {pending && ` ${PENDING[pending]}`}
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
