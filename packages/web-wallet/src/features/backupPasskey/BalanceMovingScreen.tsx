import { useNavigate } from "react-router-dom"
import { Card, PrimaryGradientButton } from "@obsidion/web-ds"
import { balanceMovingCopy } from "./backupPasskeyCopy"

/** Shown in place of a sponsored action while a backup passkey rotation moves the balance. */
export function BalanceMovingScreen() {
  const navigate = useNavigate()
  return (
    <div style={{ padding: 24, maxWidth: 520, margin: "0 auto" }}>
      <Card padding={20}>
        <div
          data-testid="balance-moving"
          style={{ display: "flex", flexDirection: "column", gap: 12 }}
        >
          <span
            className="zkm-type-card-title"
            style={{ color: "var(--text-primary)", fontFamily: "var(--font-display)" }}
          >
            {balanceMovingCopy.title}
          </span>
          <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
            {balanceMovingCopy.message}
          </span>
          <PrimaryGradientButton
            title={balanceMovingCopy.action}
            onClick={() => navigate("/settings", { state: { open: "passkeys" } })}
          />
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
