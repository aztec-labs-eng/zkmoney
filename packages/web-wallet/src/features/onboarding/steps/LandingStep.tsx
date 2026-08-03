import { useState } from "react"
import {
  Card,
  GradientHeroCard,
  GradientInitialAvatar,
  Icon,
  NumberedStepRow,
  PrimaryGradientButton,
  TextField,
} from "@obsidion/web-ds"
import { HANDLE_RE } from "../oxideOnboarding"
import { OnboardingFrame } from "../OnboardingFrame"

/**
 * Claim landing (Figma 1971:4132): hero + how-it-works + "Sign up with X".
 * The handle comes from the claim link or is typed here; the X button runs the
 * real sign-in unless the account-service is in test mode (sandbox/e2e).
 */
export function LandingStep({
  handle,
  busy,
  onSignIn,
  onEnter,
  onCancel,
}: {
  /** Reserved handle from the claim link, when present. */
  handle?: string
  busy: boolean
  onSignIn: (handle: string) => void
  /** Returning user with an existing passkey → /enter. */
  onEnter: () => void
  /**
   * Abandons an in-flight X sign-in. The only way out: COOP hides the popup from us while the user
   * is on x.com, so a closed consent window is otherwise indistinguishable from a slow one.
   */
  onCancel: () => void
}) {
  const [typed, setTyped] = useState("")
  const effective = handle ?? typed
  const valid = HANDLE_RE.test(effective)
  return (
    <OnboardingFrame
      header={false}
      cta={
        <>
          {!handle && (
            <TextField
              label="Your X handle"
              placeholder="honktheg00se"
              value={typed}
              onChange={(v) => setTyped(v.replace(/^@/, ""))}
              error={typed && !valid ? "1–15 letters, digits or underscores" : undefined}
              onSubmit={() => valid && onSignIn(effective)}
            />
          )}
          <PrimaryGradientButton
            title="Sign up with"
            isLoading={busy}
            isDisabled={!valid}
            onClick={() => onSignIn(effective)}
            trailingIcon="x-logo"
          />
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable"
            style={{
              alignSelf: "center",
              padding: "10px 8px",
              color: "var(--text-secondary)",
              fontSize: 13,
            }}
            onClick={busy ? onCancel : onEnter}
          >
            {busy ? "Cancel sign-in" : "Already claimed your @tag? Enter with your passkey"}
          </button>
        </>
      }
    >
      <GradientHeroCard
        avatar={handle ? <GradientInitialAvatar name={handle} size={80} /> : undefined}
        title={
          handle ? (
            <>
              @{handle}
              <br />
              is yours to claim
            </>
          ) : (
            "Join the waitlist by claiming your @tag with X"
          )
        }
        subtitle="Sign in with X to claim your zk.money tag and join the waitlist for private payments."
        footer={
          handle ? (
            <>
              <Icon name="lock" size={12} />
              reserved
            </>
          ) : undefined
        }
      />
      <div style={{ margin: "24px 0 10px", fontSize: 13, fontWeight: 700 }}>How it works</div>
      <Card radius={16} padding={16} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <NumberedStepRow icon="person">
          Your X handle becomes your zk.money @tag, claim it now and join the waitlist.
        </NumberedStepRow>
        <NumberedStepRow icon="at">
          Your @tag is your payment address, use it to send and receive private payments.
        </NumberedStepRow>
        <NumberedStepRow icon="gift">
          Your first transactions are free — sponsored with your claimed tag.
        </NumberedStepRow>
      </Card>
    </OnboardingFrame>
  )
}
