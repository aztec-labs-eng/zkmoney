import { protectionLevel } from "@obsidion/wallet-features/identity/protectionLevel"
import { InfoBox, KeyStatusRow, ProtectionCard, SheetShell } from "@obsidion/web-ds"
import levels from "@obsidion/wallet-features/identity/protectionLevels.copy"
import { protectionSentence } from "@obsidion/wallet-features/identity/protectionSentence"
import type { SignupPasskey } from "@obsidion/wallet-features/flows/onboarding/signupTransition"
import copy from "@obsidion/wallet-features/onboarding/steps/SignupBackup/SignupBackup.copy"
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
  continueLabel: string
  onAdd: () => void
  onUseExisting?: () => void
  existingBusy?: boolean
  error?: string
  onContinue: () => void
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
