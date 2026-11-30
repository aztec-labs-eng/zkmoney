import { KeyStatusRow, SheetCard, SheetShell } from "@obsidion/web-ds"
import { OnboardingCard } from "../../../OnboardingCard"
import type { SignupPasskey } from "@obsidion/wallet-features/flows/onboarding/signupTransition"
import copy from "@obsidion/wallet-features/onboarding/steps/SignupBackup/SignupBackup.copy"
import { signupPasskeyRow } from "../signupPasskeyRow"

/** A4: the account opens with either passkey, both listed. */
export function AccountReadyStep({
  root,
  backup,
  busy,
  continueLabel,
  onContinue,
  onClose,
}: {
  root: SignupPasskey
  backup: SignupPasskey
  busy: boolean
  /** The main path's label: funding the account, or a ticket's claim. */
  continueLabel: string
  onContinue: () => void
  onClose?: () => void
}) {
  return (
    <OnboardingCard onClose={onClose}>
      <SheetShell
        hero="protected"
        title={copy.accountReady.title}
        lead={copy.accountReady.lead}
        primary={{
          label: continueLabel,
          onClick: onContinue,
          loading: busy,
          testId: "signup-account-ready-continue",
        }}
      >
        <SheetCard label={copy.accountReady.onAccount}>
          <KeyStatusRow
            name={copy.accountReady.signup}
            detail={signupPasskeyRow(root).name}
            status="added"
          />
          <KeyStatusRow
            name={copy.accountReady.backup}
            detail={signupPasskeyRow(backup).name}
            status="added"
          />
        </SheetCard>
      </SheetShell>
    </OnboardingCard>
  )
}
