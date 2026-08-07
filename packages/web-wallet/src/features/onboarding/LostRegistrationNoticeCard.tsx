import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { Card, PrimaryGradientButton } from "@obsidion/web-ds"
import {
  acknowledgeLostRegistration,
  getPendingStore,
  lostRegistrationNotice,
} from "./webRegistration"

const COPY = {
  taken: {
    title: "Tag not available",
    body: (tag: string) =>
      `@${tag} was claimed by someone else before your registration completed. Your wallet and ` +
      "funds are unaffected — claim a new tag to continue.",
    cta: "Claim a new tag",
  },
  failed: {
    title: "Registration failed",
    body: (tag: string) =>
      `We couldn't finish registering @${tag}. Your wallet and funds are unaffected — claim a ` +
      "different tag to continue.",
    cta: "Start over",
  },
}

/**
 * What the user is owed after a lost name race: the retraction that clears the identity is silent,
 * and the next navigation would otherwise land them on /claim as if they had never been here. Reads
 * the closed record, so it survives the reload; dismissing it is the acknowledgement.
 */
export function LostRegistrationNoticeCard() {
  const navigate = useNavigate()
  const [notice, setNotice] = useState(lostRegistrationNotice)
  // A race lost mid-session closes the record under the user — surface it without a reload.
  useEffect(() => getPendingStore().onListChanged(() => setNotice(lostRegistrationNotice())), [])

  if (!notice) return null
  const copy = COPY[notice.kind]
  const dismiss = () => {
    acknowledgeLostRegistration()
    setNotice(null)
  }

  return (
    <Card padding={16} style={{ marginBottom: 24 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
          <span
            className="zkm-type-card-title"
            style={{ flex: 1, color: "var(--text-primary)", fontFamily: "var(--font-display)" }}
          >
            {copy.title}
          </span>
          <button
            type="button"
            className="zkm-btn-reset zkm-type-body-sm"
            style={{ color: "var(--text-secondary)" }}
            onClick={dismiss}
          >
            Dismiss
          </button>
        </div>
        <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
          {copy.body(notice.tag)}
        </span>
        <PrimaryGradientButton
          title={copy.cta}
          buttonStyle="dark"
          onClick={() => {
            dismiss()
            navigate("/claim")
          }}
        />
      </div>
    </Card>
  )
}
