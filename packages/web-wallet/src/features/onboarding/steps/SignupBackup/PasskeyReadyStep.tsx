import { protectionLevel } from "@obsidion/passkey-web"
import { KeyStatusRow, ProtectionCard, SheetShell } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import protectionCopy from "../../../identity/AccountProtection/AccountProtection.copy"
import { protectionSentence } from "../../../identity/AccountProtection/AccountProtection"
import { OnboardingCard } from "../../OnboardingCard"
import type { SignupPasskey } from "@obsidion/wallet-features/flows/onboarding/signupTransition"
import copy from "./SignupBackup.copy"
import styles from "./SignupBackup.module.css"
import { signupPasskeyManager, signupPasskeyRow } from "./signupPasskeyRow"

function sentence(
  passkey: SignupPasskey,
  level: ReturnType<typeof protectionLevel>,
  offered: boolean,
): string {
  const manager = signupPasskeyManager(passkey)
  if (level === "poor" && passkey.securityKey) return copy.ready.poorKey
  if (level === "good" && offered)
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
          testId: "signup-ready-continue",
        }}
      >
        <div className={styles.list} data-testid="signup-passkey-ready" data-level={level}>
          <ProtectionCard
            level={level}
            title={protectionCopy.title}
            levelLabel={protectionCopy.levels[level]}
            defaultOpen={level === "poor"}
            pill
            flush
            testId="signup-protection"
          >
            {sentence(passkey, level, offered)}
          </ProtectionCard>
          <hr className={styles.divider} />
          <KeyStatusRow
            name={copy.ready.signup}
            detail={signupPasskeyRow(passkey).name}
            icon={passkey.securityKey ? "security-key" : "passkey"}
            status="added"
          />
          {offered && (
            <KeyStatusRow
              name={copy.ready.backup}
              detail={copy.ready.backupFree}
              status="empty"
              action={{
                label: copy.ready.add,
                onClick: onAdd,
                disabled: busy,
                testId: "signup-ready-backup",
              }}
            />
          )}
        </div>
      </SheetShell>
    </OnboardingCard>
  )
}
