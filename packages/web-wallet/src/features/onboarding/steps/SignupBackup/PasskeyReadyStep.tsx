import { protectionLevel } from "@obsidion/passkey-web"
import { Icon, KeyStatusRow, ProtectionCard, SheetShell } from "@obsidion/web-ds"
import protectionCopy from "../../../identity/AccountProtection/AccountProtection.copy"
import { protectionSentence } from "../../../identity/AccountProtection/AccountProtection"
import { OnboardingCard } from "../../OnboardingCard"
import type { SignupPasskey } from "../../OnboardingScreen/signupTransition"
import copy from "./SignupBackup.copy"
import styles from "./SignupBackup.module.css"
import { signupPasskeyManager, signupPasskeyRow } from "./signupPasskeyRow"

/**
 * A3s: the passkey the signup just made and how well it protects the account. A synced one goes
 * on to the wallet, with a quiet backup row; one on a single device leads with the backup.
 */
export function PasskeyReadyStep({
  passkey,
  offered,
  busy,
  continueLabel,
  onAdd,
  onContinue,
  onBack,
  onClose,
}: {
  passkey: SignupPasskey
  /** The registration installs a backup beside the sign-up passkey. */
  offered: boolean
  busy: boolean
  /** The main path's label: funding the account, or a ticket's claim. */
  continueLabel: string
  onAdd: () => void
  onContinue: () => void
  /** Gives the passkey up for another. */
  onBack?: () => void
  onClose?: () => void
}) {
  const level = protectionLevel({ passkeys: 1, deviceBound: passkey.deviceBound })
  const leadsWithBackup = offered && level === "poor"
  const row = signupPasskeyRow(passkey)
  const next = { label: continueLabel, onClick: onContinue, loading: busy }
  return (
    <OnboardingCard
      className="ww-modal--create"
      onBack={busy ? undefined : onBack}
      onClose={onClose}
    >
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
              levelLabel={protectionCopy.levels[level]}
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
          {offered && !leadsWithBackup && (
            <div className={styles.add}>
              <button
                type="button"
                className={`zkm-btn-reset ${styles.link}`}
                onClick={onAdd}
                disabled={busy}
                data-testid="signup-ready-add"
              >
                <Icon name="plus" size={14} />
                {copy.ready.addBackup}
              </button>
              <p className={`zkm-type-caption ${styles.note}`}>{copy.ready.addNote}</p>
            </div>
          )}
        </div>
        {leadsWithBackup && (
          <p className={`zkm-type-caption ${styles.note}`}>{copy.ready.addNote}</p>
        )}
      </SheetShell>
    </OnboardingCard>
  )
}
