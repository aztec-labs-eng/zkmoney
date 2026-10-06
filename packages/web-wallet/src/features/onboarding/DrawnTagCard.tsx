import { Card, PrimaryGradientButton } from "@obsidion/web-ds"
import { useNavigate } from "react-router-dom"
import { useOpenRegistration } from "./openRegistration"
import { useRegistrationTerms } from "./registrationTerms"

/**
 * The door to a name of the user's own while their drawn tag still waits for its deposit. Funded,
 * the tag is on the Registry and only a rename changes it, so the card goes with the deposit.
 */
export function DrawnTagCard() {
  const navigate = useNavigate()
  const open = useOpenRegistration()
  const terms = useRegistrationTerms(open?.record.account, open?.record.tag)
  if (!open || open.stage !== "reserved" || !terms?.drawn) return null
  return (
    <Card padding={16} style={{ marginBottom: 24 }}>
      <div
        data-testid="drawn-tag-prompt"
        style={{ display: "flex", flexDirection: "column", gap: 10 }}
      >
        <span
          className="zkm-type-card-title"
          style={{ color: "var(--text-primary)", fontFamily: "var(--font-display)" }}
        >
          @{open.record.tag} was picked for you
        </span>
        <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
          Choose your own name before your first deposit. People pay a name, so make it yours.
        </span>
        <PrimaryGradientButton
          title="Choose your name"
          onClick={() => navigate("/claim?pick=1")}
          testId="drawn-tag-choose"
        />
      </div>
    </Card>
  )
}
