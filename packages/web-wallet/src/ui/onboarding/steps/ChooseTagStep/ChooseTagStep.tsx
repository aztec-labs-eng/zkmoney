import { useRef, useState, type ComponentProps, type ReactNode } from "react"
import { flushSync } from "react-dom"
import { PrimaryGradientButton, TextLink } from "@obsidion/web-ds"
import { usePhoneLayout } from "../../../parts/usePhoneLayout"
import { useSession } from "../../../../session/session"
import { OnboardingCard } from "../../OnboardingCard"
import { tagSubmit, type TagField } from "@obsidion/front-core"
import {
  GoldenTicketArt,
  GoldenTicketHead,
  GoldenTicketIntro,
  ticketClaimLabel,
  ticketIntroShows,
} from "../GoldenTicketHead"
import { SignupStepper } from "../SignupStepper"
import { TagFieldStatus } from "../../../registration/TagFieldStatus/TagFieldStatus"
import copy from "@obsidion/wallet-features/onboarding/steps/ChooseTagStep/ChooseTagStep.copy"
import styles from "./ChooseTagStep.module.css"
import {
  TagAvailabilityNotes,
  type InviteNotice,
} from "../../../registration/TagAvailabilityNotes/TagAvailabilityNotes"

/**
 * Step one of a paylink-funded signup (mockup frame 6): the golden ticket, what the link pays, and
 * the tag field and the payment's split inside the stepper modal, over the invitation the visitor
 * came from. The claim button checks the name with the claim server and moves to the passkey step.
 */
export function ChooseTagStep({
  ticket,
  split,
  warning,
  held = false,
  tagField,
  onType,
  busy,
  notice,
  resuming = false,
  boundGrantOwner = false,
  onBoundGrant,
  onClaim,
  onLogIn,
  onCancel,
  onClose,
}: {
  ticket: ComponentProps<typeof GoldenTicketHead>
  /** The payment's split rows and notices. */
  split?: ReactNode
  /** Read before the tap that starts the passkey. */
  warning?: ReactNode
  /** The split cannot pay for the account yet. */
  held?: boolean
  /** The tag field the signup flow keeps and probes. */
  tagField: TagField
  onType: (raw: string) => void
  busy: boolean
  notice?: InviteNotice
  resuming?: boolean
  boundGrantOwner?: boolean
  onBoundGrant?: (handle: string) => void
  onClaim: (handle: string) => void
  onLogIn: () => void
  /** Abandons the claim-status read the busy state is waiting on. */
  onCancel: () => void
  onClose: () => void
}) {
  // The phone intro covers the form: it stays out of reach until the intro is opened.
  const { device } = useSession()
  const [covered, setCovered] = useState(() => ticketIntroShows(device.get().ticketIntroSeen))
  const field = useRef<HTMLInputElement>(null)
  // On a phone focusing the field opens the keyboard and scrolls the sheet: the user taps it instead.
  const phone = usePhoneLayout()
  const { typed, status: availability, checking } = tagField
  const offer = tagSubmit(tagField, { resuming, boundGrantOwner, held })
  const { valid, recoverBoundGrant, allowBlocked, grantUnverified, submittable } = offer
  const [explained, setExplained] = useState(false)
  // A tag that cannot be taken says why only when the button is tapped, so typing does not flash
  // errors: the button looks off but still takes the tap.
  const dimmed = !submittable && !busy && !checking
  const submit = () => {
    if (dimmed) return setExplained(true)
    if (!submittable || busy) return
    if (recoverBoundGrant) onBoundGrant?.(typed)
    else onClaim(typed)
  }
  return (
    <OnboardingCard
      className={`ww-modal--create ww-signup-step ww-ticket-step ${styles.step}`}
      onClose={busy ? undefined : onClose}
    >
      <form
        className={styles.layout}
        inert={covered}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className="ww-ticket-step__main">
          <SignupStepper current={0} />
          <GoldenTicketHead {...ticket} />
          <div className="ww-invite-field">
            <span className="ww-invite-field__label">{copy.tagLabel}</span>
            <label className="ww-invite-field__input zkm-field-focus">
              <span>{copy.at}</span>
              <input
                data-testid="choose-tag-field"
                aria-label={copy.tagLabel}
                placeholder={copy.tagPlaceholder}
                value={typed}
                ref={field}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus={!phone && !typed && !covered}
                data-autofocus={(!phone && !covered) || undefined}
                onChange={(e) => {
                  setExplained(false)
                  onType(e.target.value)
                }}
                disabled={busy}
              />
              <TagFieldStatus checking={checking} ok={submittable} />
              <span>{copy.domain}</span>
            </label>
          </div>
          <TagAvailabilityNotes
            typed={typed}
            valid={valid}
            explained={explained}
            availability={availability}
            resuming={resuming}
            allowBlocked={allowBlocked}
            grantUnverified={grantUnverified}
            grantBound={recoverBoundGrant}
            notice={notice}
            onLogIn={onLogIn}
          />
          {split && <div className={styles.rows}>{split}</div>}
          {warning}
          <div className="ww-sheet__actions">
            <PrimaryGradientButton
              title={
                recoverBoundGrant
                  ? copy.continueWithPasskey
                  : (valid &&
                      ticketClaimLabel(
                        typed,
                        ticket.amount,
                        ticket.tokenDecimals,
                        ticket.tokenSymbol,
                      )) ||
                    copy.claimTag
              }
              isDisabled={!submittable && !dimmed}
              isDimmed={dimmed}
              isLoading={busy}
              onClick={submit}
            />
            {busy && (
              <button
                type="button"
                className="zkm-btn-reset zkm-pressable ww-invite-cancel"
                onClick={onCancel}
              >
                {copy.cancel}
              </button>
            )}
            <p className="ww-invite-modal-foot">
              {copy.haveAccount}{" "}
              <TextLink onClick={onLogIn} inline gradient>
                {copy.showPasskeys}
              </TextLink>
            </p>
          </div>
        </div>
        <GoldenTicketArt {...ticket} tag={valid ? typed : ""} />
      </form>
      <GoldenTicketIntro
        {...ticket}
        onGone={() => {
          flushSync(() => setCovered(false))
          if (!phone) field.current?.focus()
        }}
      />
    </OnboardingCard>
  )
}
