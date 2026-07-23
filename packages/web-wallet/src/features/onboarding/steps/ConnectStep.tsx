import type { FpcStage } from "../oxideOnboarding"
import { OnboardingFrame } from "../OnboardingFrame"
import { StageProgress } from "../../../ui/StageProgress"

const STAGES: { key: FpcStage; label: string }[] = [
  { key: "deriving", label: "Deriving your account keys" },
  { key: "signing", label: "Authorizing with your passkey" },
  { key: "proving", label: "Proving your claim — this can take a minute" },
  { key: "submitting", label: "Submitting your sponsored setup" },
]

/**
 * The FPC connection: ClaimFPC subscription + sponsored account setup, the
 * first (WASM-proven) transaction the user ever runs. Auto-runs; progress only.
 */
export function ConnectStep({ stage }: { stage?: FpcStage }) {
  return (
    <OnboardingFrame>
      <h1 style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.25, margin: "12px 0 8px" }}>
        Setting up your account
      </h1>
      <p style={{ color: "var(--text-secondary)", fontSize: 14, lineHeight: 1.45, margin: "0 0 24px" }}>
        Your setup is sponsored — free transactions are included with your claimed tag. Keep this
        tab open while we prove and submit it.
      </p>
      <StageProgress stages={STAGES} activeKey={stage} />
    </OnboardingFrame>
  )
}
