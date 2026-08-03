import { Card, NumberedStepRow, PrimaryGradientButton } from "@obsidion/web-ds"
import { OnboardingFrame } from "../OnboardingFrame"

/** The three Figma passkey benefit lines (4737:2917-2931), shared with /enter. */
export function PasskeyBenefits() {
  return (
    <Card radius={16} padding={16} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <NumberedStepRow icon="key">
        Use this passkey to enter zk.money. Nothing to remember, nothing to lose.
      </NumberedStepRow>
      <NumberedStepRow icon="lock">
        Passkeys can't be phished or stolen the way passwords can.
      </NumberedStepRow>
      <NumberedStepRow icon="lock-shield">
        Built for self-custody. Only you can access your account.
      </NumberedStepRow>
    </Card>
  )
}

/** Passkey creation for a fresh claim: PRF→MSK→address, then the gasless tag claim. */
export function PasskeyStep({
  handle,
  busy,
  onCreate,
  onReuse,
}: {
  handle: string
  busy: boolean
  onCreate: () => void
  onReuse: () => void
}) {
  return (
    <OnboardingFrame
      cta={
        <>
          <PrimaryGradientButton title="Create passkey" isLoading={busy} onClick={onCreate} />
          <PrimaryGradientButton
            title="Use existing passkey"
            buttonStyle="dark"
            isDisabled={busy}
            onClick={onReuse}
          />
        </>
      }
    >
      <h1
        className="zkm-type-title-md"
        style={{ color: "var(--text-primary)", margin: "12px 0 8px" }}
      >
        Secure @{handle} with a passkey
      </h1>
      <p className="zkm-type-body" style={{ color: "var(--text-secondary)", margin: "0 0 24px" }}>
        Your passkey is your zk.money account — it derives your private keys on this device and
        claims your @tag. Nothing is stored on a server.
      </p>
      <PasskeyBenefits />
    </OnboardingFrame>
  )
}
