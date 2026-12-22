import type { ReactNode } from "react"
import { Icon } from "@obsidion/web-ds"
import { OnboardingCard } from "../OnboardingCard"
import { SignupStepper } from "./SignupStepper"

export function WelcomeStep({
  tag,
  resuming = false,
  gated = false,
  busy = false,
  split,
  notices,
  actions,
  onClose,
}: {
  tag: string
  resuming?: boolean
  gated?: boolean
  busy?: boolean
  split?: ReactNode
  notices?: ReactNode
  actions: ReactNode
  onClose?: () => void
}) {
  return (
    <OnboardingCard className="ww-modal--create ww-signup-step" onClose={onClose}>
      <SignupStepper current={1} />
      {!gated && !busy && (
        <>
          <div className="ww-invite-modal-head">
            <span className="ww-invite-modal-badge">
              <Icon name="user-plus" size={32} color="#fff" />
            </span>
            <h2 className="ww-invite-modal-title ww-invite-modal-title--lg">
              {resuming ? "Continue your signup" : `Welcome ${tag}`}
            </h2>
          </div>
        </>
      )}
      {!gated && split}
      {notices}
      {actions}
    </OnboardingCard>
  )
}
