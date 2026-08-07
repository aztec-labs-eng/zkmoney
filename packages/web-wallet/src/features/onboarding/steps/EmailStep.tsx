import { useState } from "react"
import { PrimaryGradientButton, StatusPill, TextField } from "@obsidion/web-ds"
import { OnboardingFrame } from "../OnboardingFrame"

/** Post-claim email opt-in (Figma 5109:4662, "Stay in the loop"). */
export function EmailStep({
  handle,
  busy,
  onSubmit,
  onSkip,
}: {
  handle: string
  busy: boolean
  onSubmit: (email: string) => void
  onSkip: () => void
}) {
  const [email, setEmail] = useState("")
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  return (
    <OnboardingFrame
      cta={
        <>
          <PrimaryGradientButton
            title="Add email"
            isLoading={busy}
            isDisabled={!valid}
            onClick={() => onSubmit(email)}
          />
          <PrimaryGradientButton title="Skip for now" buttonStyle="dark" onClick={onSkip} />
        </>
      }
    >
      <div style={{ display: "flex", justifyContent: "center", marginBottom: 16 }}>
        <StatusPill
          label={`@${handle} · Claimed`}
          icon="check-seal"
          iconColor="var(--accent-green)"
        />
      </div>
      <h1
        className="zkm-type-title-md"
        style={{ color: "var(--text-primary)", margin: "0 0 8px", textAlign: "center" }}
      >
        Stay in the loop
      </h1>
      <p
        className="zkm-type-body"
        style={{ color: "var(--text-secondary)", margin: "0 0 24px", textAlign: "center" }}
      >
        Add your email so we can notify you when zk.money opens.
      </p>
      <TextField
        label="Email"
        placeholder="example@email.com"
        type="email"
        inputMode="email"
        value={email}
        onChange={setEmail}
        onSubmit={() => valid && onSubmit(email)}
      />
    </OnboardingFrame>
  )
}
