import { useNavigate } from "react-router-dom"
import { Card } from "@obsidion/web-ds"
import { linkWaitsCopy } from "./backupPasskeyCopy"

/** Shown in place of a new paylink while a backup passkey add has yet to switch the account. */
export function LinkWaitsScreen() {
  const navigate = useNavigate()
  return (
    <div style={{ padding: 24, maxWidth: 520, margin: "0 auto" }}>
      <Card padding={20}>
        <div data-testid="link-waits" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <span
            className="zkm-type-card-title"
            style={{ color: "var(--text-primary)", fontFamily: "var(--font-display)" }}
          >
            {linkWaitsCopy.title}
          </span>
          <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
            {linkWaitsCopy.message}
          </span>
          <button
            type="button"
            className="zkm-btn-reset ww-invite__link"
            style={{ width: "fit-content", alignSelf: "center", fontSize: 14 }}
            onClick={() => navigate("/")}
          >
            Back to wallet
          </button>
        </div>
      </Card>
    </div>
  )
}
