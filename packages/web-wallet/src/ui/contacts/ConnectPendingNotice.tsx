import { useState } from "react"
import { Card } from "@obsidion/web-ds"
import { hasConnectStash } from "@obsidion/wallet-features/connectStash"
import { tabStash } from "../../platform/storage/tabStash"
import copy from "@obsidion/wallet-features/contacts/ConnectPendingNotice.copy"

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
