import { protectionLevel } from "@obsidion/wallet-features/identity/protectionLevel"
import { Icon, KeyStatusRow, ProtectionCard, SheetShell } from "@obsidion/web-ds"
import levels from "@obsidion/wallet-features/identity/protectionLevels.copy"
import { protectionSentence } from "@obsidion/wallet-features/identity/protectionSentence"
import { OnboardingCard } from "../../../OnboardingCard"
import type { SignupPasskey } from "@obsidion/wallet-features/flows/onboarding/signupTransition"
import copy from "@obsidion/wallet-features/onboarding/steps/SignupBackup/SignupBackup.copy"
import styles from "./PasskeyReadyStep.module.css"
import { signupPasskeyManager, signupPasskeyRow } from "../signupPasskeyRow"

/**
 * A3s: the passkey the signup just made and how well it protects the account. A synced one goes
 * on to the wallet, with a quiet backup row; one on a single device leads with the backup.
 */
export function PasskeyReadyStep({
  passkey,
  busy,
  continueLabel,
  onAdd,
  onContinue,
  onClose,
}: {
  passkey: SignupPasskey
  busy: boolean
  /** The main path's label: funding the account, or a ticket's claim. */
  continueLabel: string
  onAdd: () => void
  onContinue: () => void
  onClose?: () => void
}) {
  const level = protectionLevel({ passkeys: 1, deviceBound: passkey.deviceBound })
  const leadsWithBackup = level === "poor"
  const row = signupPasskeyRow(passkey)
  const next = { label: continueLabel, onClick: onContinue, loading: busy }
  return (
    <OnboardingCard onClose={onClose}>
      <SheetShell
        hero="ready"
        title={copy.ready.title}
        primary={
          leadsWithBackup
            ? { label: copy.ready.addBackup, onClick: onAdd, testId: "signup-ready-backup" }
            : { ...next, testId: "signup-ready-continue" }
        }
        {...(leadsWithBackup && {
          secondary: {
            label: copy.ready.withoutBackup,
            onClick: onContinue,
            loading: busy,
            testId: "signup-ready-continue",
          },
        })}
      >
        <div className={styles.card} data-testid="signup-passkey-ready" data-level={level}>
          <div className={styles.passkey}>
            <KeyStatusRow name={row.name} detail={row.detail} />
          </div>
          <div>
            <ProtectionCard
              level={level}
              title={copy.ready.protection}
              levelLabel={levels[level]}
              defaultOpen={level === "poor"}
              pill
              flush
              testId="signup-protection"
            >
              {protectionSentence({
                level,
                passkeys: 1,
                manager: signupPasskeyManager(passkey),
                securityKey: passkey.securityKey,
              })}
            </ProtectionCard>
          </div>
          {!leadsWithBackup && (
            <button
              type="button"
              className={`zkm-btn-reset zkm-pressable zkm-type-body-semi ${styles.add}`}
              onClick={onAdd}
              disabled={busy}
              data-testid="signup-ready-add"
            >
              <Icon name="plus" size={16} />
              {copy.ready.addBackup}
            </button>
          )}
        </div>
      </SheetShell>
    </OnboardingCard>
  )
}
