import { useEffect, useState } from "react"
import { GradientInitialAvatar, Icon } from "@obsidion/web-ds"
import { envDisplayName, formatDate } from "../domain"
import { useServices } from "../services/ServicesContext"
import { useSession } from "../state/SessionProvider"
import { usePrefs } from "../state/PrefsProvider"
import { ENV_LIFECYCLE_THEME } from "./LifecycleBadge"

/** Persistent trust header: environments dropdown and the connected account. */
export function AppHeader() {
  const { manifest } = useServices()
  const { account, disconnect } = useSession()
  const { expertMode } = usePrefs()
  const [envsOpen, setEnvsOpen] = useState(false)
  const envs = manifest.environments()

  useEffect(() => {
    if (!envsOpen) return
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setEnvsOpen(false)
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [envsOpen])

  return (
    <header className="rk-header">
      <div className="rk-header__group" style={{ marginLeft: "auto" }}>
        <div className="rk-popover-anchor">
          <button
            type="button"
            className="zkm-btn-reset rk-linkbtn"
            style={{ display: "flex", alignItems: "center", gap: 6 }}
            aria-expanded={envsOpen}
            onClick={() => setEnvsOpen((open) => !open)}
          >
            {envs.length} environments
            <Icon name="chevron-down" size={14} />
          </button>
          {envsOpen && (
            <>
              <div className="rk-popover__scrim" onClick={() => setEnvsOpen(false)} />
              <div className="rk-popover">
                {envs.map((env) => {
                  const theme = ENV_LIFECYCLE_THEME[env.lifecycle]
                  return (
                    <div key={env.id} className="rk-popover__row">
                      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                        <span className="zkm-type-card-title" style={{ whiteSpace: "nowrap" }}>
                          {envDisplayName(env)}
                        </span>
                        <span
                          className="zkm-type-caption"
                          style={{ color: "var(--text-secondary)", whiteSpace: "nowrap" }}
                        >
                          {env.portalName} · {env.l2Token.symbol}
                        </span>
                        {expertMode && (
                          <span
                            className="rk-mono"
                            style={{ whiteSpace: "nowrap", wordBreak: "normal" }}
                          >
                            {env.portalAddress}
                          </span>
                        )}
                      </div>
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          whiteSpace: "nowrap",
                          fontSize: 13,
                        }}
                      >
                        <Icon name={theme.icon} size={13} color={theme.color} />
                        <span style={{ color: theme.color }}>{theme.label}</span>
                        {env.frozenAt && (
                          <span style={{ color: "var(--text-secondary)" }}>
                            · {formatDate(env.frozenAt)}
                          </span>
                        )}
                      </span>
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </div>
        {account && (
          <>
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <GradientInitialAvatar name={account.label} size={28} />
              <span className="zkm-type-body-med">{account.label}</span>
            </span>
            <button type="button" className="zkm-btn-reset rk-linkbtn" onClick={disconnect}>
              Disconnect
            </button>
          </>
        )}
      </div>
    </header>
  )
}
