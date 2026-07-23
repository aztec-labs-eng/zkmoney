import { Card, NumberedStepRow, PrimaryGradientButton } from "@obsidion/web-ds"
import { OnboardingFrame } from "../OnboardingFrame"

/** No reservation for the signed-in handle (Figma 5119:6251). */
export function NoReservationStep({ handle, onRetry }: { handle: string; onRetry: () => void }) {
  return (
    <OnboardingFrame
      cta={<PrimaryGradientButton title="Try another X account" buttonStyle="dark" onClick={onRetry} />}
    >
      <h1 style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.25, margin: "12px 0 8px" }}>
        No reservation for this X handle found
      </h1>
      <p style={{ color: "var(--text-secondary)", fontSize: 14, lineHeight: 1.45, margin: "0 0 24px" }}>
        @{handle} doesn't have a zk.money reservation yet. To claim a @tag, you first need to
        request an invite — see the post on X for details.
      </p>
      <Card radius={16} padding={16} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <NumberedStepRow index={1}>Visit our launch post on X</NumberedStepRow>
        <NumberedStepRow index={2}>Comment to claim with your X handle</NumberedStepRow>
        <NumberedStepRow index={3}>Verify ownership and claim your @tag</NumberedStepRow>
      </Card>
    </OnboardingFrame>
  )
}
