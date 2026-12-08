import { useState } from "react"
import { Card } from "@zkmoney/design-system"
import { hasConnectStash } from "@zkmoney/wallet-features/connectStash"
import { tabStash } from "../../platform/storage/tabStash"
import copy from "@zkmoney/wallet-features/contacts/ConnectPendingNotice.copy"

/**
 * Signup and sign-in context for a visitor who opened a connect link: the link waits in this tab
 * and asks to add the contact once they are in. It names no one, because the tag in the link is
 * only verified after sign-in.
 */
export function ConnectPendingNotice() {
  const [pending] = useState(() => hasConnectStash(tabStash))
  if (!pending) return null
  return (
    <Card padding={16} style={{ marginBottom: 24 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <span
          className="zkm-type-card-title"
          style={{ color: "var(--text-primary)", fontFamily: "var(--font-display)" }}
        >
          {copy.title}
        </span>
        <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
          {copy.body}
        </span>
      </div>
    </Card>
  )
}
