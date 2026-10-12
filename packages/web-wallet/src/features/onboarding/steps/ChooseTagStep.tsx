import { useState, type ComponentProps } from "react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { normalizeTag } from "@obsidion/front-core"
import { OnboardingCard } from "../OnboardingCard"
import { nameIsUnavailable, useNameAvailability, type RouteNameGrant } from "../nameAvailability"
import { GoldenTicketHead } from "./GoldenTicketHead"
import { SignupStepper } from "./SignupStepper"
import { TagAvailabilityNotes, type InviteNotice } from "./TagAvailabilityNotes"

/**
 * Step one of a paylink-funded signup (mockup frame 6): the golden ticket, what the link pays, and
 * the tag field inside the stepper modal, over the invitation the visitor came from. "Claim tag"
 * checks the name with the claim server and moves to the passkey step.
 */
export function ChooseTagStep({
  ticket,
  initialHandle,
  busy,
  notice,
  resuming = false,
  grant,
  boundGrantOwner = false,
  onBoundGrant,
  onClaim,
  onLogIn,
  onCancel,
  onClose,
}: {
  ticket: ComponentProps<typeof GoldenTicketHead>
  initialHandle?: string
  busy: boolean
  notice?: InviteNotice
  resuming?: boolean
  grant?: RouteNameGrant
  boundGrantOwner?: boolean
  onBoundGrant?: (handle: string) => void
  onClaim: (handle: string) => void
  onLogIn: () => void
  /** Abandons the claim-status read the busy state is waiting on. */
  onCancel: () => void
  onClose: () => void
}) {
  const [typed, setTyped] = useState(normalizeTag(initialHandle ?? "") ?? "")
  const valid = normalizeTag(typed) !== null
  const grantToken = grant?.handle === normalizeTag(typed) ? grant.token : undefined
  const {
    status: availability,
    checking,
    grantValid,
    grantBound,
  } = useNameAvailability(typed, true, grantToken)
  const recoverBoundGrant = Boolean(grantToken && grantBound && !boundGrantOwner)
  const allowBlocked = Boolean(grantToken && (grantValid || (grantBound && boundGrantOwner)))
  const grantUnverified = Boolean(grantToken && availability === "unknown" && !checking)
  const taken = nameIsUnavailable(availability, { resuming, allowBlocked })
  const submittable = valid && (!taken || recoverBoundGrant) && !checking && !grantUnverified
  const submit = () => {
    if (!submittable || busy) return
    if (recoverBoundGrant) onBoundGrant?.(typed)
    else onClaim(typed)
  }
  return (
    <OnboardingCard
      className="ww-modal--create ww-signup-step"
      onClose={busy ? undefined : onClose}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <SignupStepper current={0} />
        <GoldenTicketHead {...ticket} />
        <label className="ww-invite-field">
          <span className="ww-invite-field__label">Your tag</span>
          <span className="ww-invite-field__input">
            <span>@</span>
            <input
              aria-label="Your tag"
              placeholder="tag"
              value={typed}
              autoFocus={!initialHandle}
              data-autofocus
              onChange={(e) => setTyped(e.target.value.replace(/^@/, "").toLowerCase())}
              disabled={busy}
            />
            <span>.zk.money</span>
          </span>
        </label>
        <TagAvailabilityNotes
          typed={typed}
          valid={valid}
          availability={availability}
          checking={checking}
          resuming={resuming}
          allowBlocked={allowBlocked}
          grantUnverified={grantUnverified}
          grantBound={recoverBoundGrant}
          notice={notice}
          onLogIn={onLogIn}
        />
        <PrimaryGradientButton
          title={recoverBoundGrant ? "Continue with passkey" : "Claim tag"}
          isDisabled={!submittable}
          isLoading={busy}
          onClick={submit}
        />
        {busy && (
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-invite-cancel"
            onClick={onCancel}
          >
            Cancel
          </button>
        )}
        <p className="ww-invite-modal-foot">
          Already have an account?{" "}
          <button type="button" className="zkm-btn-reset ww-invite__link" onClick={onLogIn}>
            Show passkeys
          </button>
        </p>
      </form>
    </OnboardingCard>
  )
}
