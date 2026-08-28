import { useNavigate } from "react-router-dom"
import { Card, PrimaryGradientButton } from "@obsidion/web-ds"

/**
 * Shown in place of a sponsored action when the account has no name. Fees for these rails are
 * billed through ClaimFPC, whose eligibility is the NameClaim, so the action cannot be paid for
 * until a name is registered. The user reaches this by attempting the action, not before.
 */
export function NameRequiredScreen() {
  const navigate = useNavigate()
  return (
    <div style={{ padding: 24, maxWidth: 520, margin: "0 auto" }}>
      <Card padding={20}>
        <div
          data-testid="name-required"
          style={{ display: "flex", flexDirection: "column", gap: 12 }}
        >
          <span
            className="zkm-type-card-title"
            style={{ color: "var(--text-primary)", fontFamily: "var(--font-display)" }}
          >
            Register a name first
          </span>
          <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
            Sending, depositing and withdrawing are paid for by your registration. Register a name
            to unlock them.
          </span>
          <PrimaryGradientButton title="Register a name" onClick={() => navigate("/claim")} />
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
