import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { OnboardingCard, OnboardingSpinnerBody } from "../OnboardingCard"

export function ClaimTagModal({
  handle,
  busy,
  error,
  onClaim,
  onCancel,
  onClose,
  instead,
}: {
  handle: string
  busy: boolean
  error?: string
  onClaim: () => void
  instead?: { title: string; onClick: () => void }
  onCancel: () => void
  onClose: () => void
}) {
  if (busy) {
    return (
      <OnboardingCard
        className="ww-modal--create"
        banner={`People pay to '${handle}.zk.money', instead of a complex 0x hex address.`}
      >
        <OnboardingSpinnerBody label="Claiming your tag…" onCancel={onCancel} />
      </OnboardingCard>
    )
  }
  return (
    <OnboardingCard onClose={onClose}>
      <div className="ww-invite-modal-head" data-testid="claim-tag-modal">
        <Icon name="check-seal" size={56} color="var(--accent-indigo)" />
        <h2 className="ww-invite-modal-title">You're almost in</h2>
        <p className="ww-invite-modal-body">
          Claim '{handle}.zk.money' as your zk.money payments @tag.
        </p>
      </div>
      {error && (
        <p className="ww-invite-modal-error" role="alert">
          {error}
        </p>
      )}
      <PrimaryGradientButton {...(instead ?? { title: "Claim @tag", onClick: onClaim })} />
    </OnboardingCard>
  )
}
