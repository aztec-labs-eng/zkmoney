import { protectionLevel } from "@zkmoney/wallet-features/identity/protectionLevel"
import { InfoBox, KeyStatusRow, ProtectionCard, SheetShell } from "@zkmoney/design-system"
import levels from "@zkmoney/wallet-features/identity/protectionLevels.copy"
import { protectionSentence } from "@zkmoney/wallet-features/identity/protectionSentence"
import type { SignupPasskey } from "@zkmoney/wallet-features/flows/onboarding/signupTransition"
import copy from "@zkmoney/wallet-features/onboarding/steps/SignupBackup/SignupBackup.copy"
import { fmt } from "../../../../../lib/fmt"
import { OnboardingCard } from "../../../OnboardingCard"
import styles from "../passkeyList.module.css"
import { signupPasskeyManager, signupPasskeyRow } from "../signupPasskeyRow"

function sentence(passkey: SignupPasskey, level: ReturnType<typeof protectionLevel>): string {
  const manager = signupPasskeyManager(passkey)
  if (level === "poor" && passkey.securityKey) return copy.ready.poorKey
  if (level === "good")
    return manager ? fmt(copy.ready.goodBackup, { manager }) : copy.ready.goodBackupUnknown
  return protectionSentence({ level, passkeys: 1, manager, securityKey: passkey.securityKey })
}

/**
 * A3s: the passkey the signup just made and how well it protects the account, as one list: the
 * protection, the sign-up passkey, then the backup slot the registration can still fill for free.
 * Every level goes on to the wallet; a poor one opens its protection to say why a backup matters.
 */
export function PasskeyReadyStep({
  passkey,
  busy,
  continueLabel,
  onAdd,
  onUseExisting,
  existingBusy = false,
  error,
  onContinue,
  onBack,
  onClose,
}: {
  passkey: SignupPasskey
  busy: boolean
  /** The main path's label: funding the account, or a ticket's claim. */
  continueLabel: string
  onAdd: () => void
  /** A restarted signup's way back to the backup its first run added. */
  onUseExisting?: () => void
  /** The backup the account already has is being picked. */
  existingBusy?: boolean
  /** Why the backup the account already has couldn't be used. */
  error?: string
  onContinue: () => void
  /** Gives the passkey up for another. */
  onBack?: () => void
  onClose?: () => void
}) {
  const level = protectionLevel({ passkeys: 1, deviceBound: passkey.deviceBound })
  return (
    <OnboardingCard
      className="ww-modal--create"
      onBack={busy ? undefined : onBack}
      onClose={onClose}
    >
      <SheetShell
        hero="ready"
        title={copy.ready.title}
        primary={{
          label: continueLabel,
          onClick: onContinue,
          loading: busy,
          disabled: existingBusy,
          testId: "signup-ready-continue",
        }}
        {...(onUseExisting && {
          secondary: {
            label: copy.ready.useExisting,
            onClick: onUseExisting,
            disabled: busy,
            loading: existingBusy,
            testId: "signup-ready-existing-backup",
          },
        })}
      >
        {error && (
          <InfoBox tone="alert">
            <span role="alert" data-testid="signup-ready-error">
              {error}
            </span>
          </InfoBox>
        )}
        <div className={styles.list} data-testid="signup-passkey-ready" data-level={level}>
          <ProtectionCard
            level={level}
            title={copy.protection}
            levelLabel={levels[level]}
            defaultOpen={level === "poor"}
            pill
            flush
            testId="signup-protection"
          >
            {sentence(passkey, level)}
          </ProtectionCard>
          <hr className={styles.divider} />
          <KeyStatusRow
            name={copy.ready.signup}
            detail={signupPasskeyRow(passkey).name}
            icon={passkey.securityKey ? "security-key" : "passkey"}
            status="added"
          />
          <KeyStatusRow
            name={copy.ready.backup}
            detail={copy.ready.backupFree}
            status="empty"
            action={{
              label: copy.ready.add,
              onClick: onAdd,
              disabled: busy || existingBusy,
              testId: "signup-ready-backup",
            }}
          />
        </div>
      </SheetShell>
    </OnboardingCard>
  )
}
