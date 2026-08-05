import { useState } from "react"
import { Callout, PrimaryGradientButton } from "@obsidion/web-ds"
import type { FlowPlan } from "../../../domain"
import { useServices } from "../../../services/ServicesContext"
import { useSession } from "../../../state/SessionProvider"

/** Step 3: sign the authorization with the passkey or imported key (mocked ceremony). */
export function StepSign({ plan, onSigned }: { plan: FlowPlan; onSigned: () => void }) {
  const { submission } = useServices()
  const { account } = useSession()
  const [busy, setBusy] = useState(false)

  const sign = async () => {
    setBusy(true)
    try {
      await submission.authorize(plan.action)
      onSigned()
    } finally {
      setBusy(false)
    }
  }

  const label = account?.method === "master-secret" ? "Sign with imported key" : "Sign with passkey"
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <Callout tone="info" title="You're signing one authorization">
        The signature covers exactly the action you just reviewed, nothing else. You can close this
        page at any point and pick the item up again later.
      </Callout>
      <PrimaryGradientButton
        title={busy ? "Waiting for your signature…" : label}
        isLoading={busy}
        onClick={sign}
      />
    </div>
  )
}
