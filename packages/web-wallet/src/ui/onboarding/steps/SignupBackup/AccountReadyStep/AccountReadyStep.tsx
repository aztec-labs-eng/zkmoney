import { protectionLevel } from "@obsidion/passkey-web"
import { KeyStatusRow, ProtectionCard, SheetShell } from "@obsidion/web-ds"
import levels from "@obsidion/wallet-features/identity/protectionLevels.copy"
import type { SignupPasskey } from "@obsidion/wallet-features/flows/onboarding/signupTransition"
import copy from "@obsidion/wallet-features/onboarding/steps/SignupBackup/SignupBackup.copy"
import protectionCopy from "../../../../backupPasskey/AccountProtection/AccountProtection.copy"
import { protectionSentence } from "../../../../identity/protectionSentence"
import { OnboardingCard } from "../../../OnboardingCard"
import styles from "../passkeyList.module.css"
import { signupPasskeyRow } from "../signupPasskeyRow"

/** A4: the account opens with either passkey: its protection, then both passkeys, as one list. */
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
  const passkeys = 2
  const level = protectionLevel({ passkeys, deviceBound: root.deviceBound })
  return (
    <OnboardingCard className="ww-modal--create" onClose={onClose}>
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
        <div className={styles.list}>
          <ProtectionCard
            level={level}
            title={protectionCopy.title}
            levelLabel={levels[level]}
            pill
            flush
          >
            {protectionSentence({ level, passkeys, securityKey: root.securityKey })}
          </ProtectionCard>
          <hr className={styles.divider} />
          <KeyStatusRow
            name={copy.accountReady.signup}
            detail={signupPasskeyRow(root).name}
            icon={root.securityKey ? "security-key" : "passkey"}
            status="added"
          />
          <KeyStatusRow
            name={copy.accountReady.backup}
            detail={signupPasskeyRow(backup).name}
            icon={backup.securityKey ? "security-key" : "passkey"}
            status="added"
          />
        </div>
      </SheetShell>
    </OnboardingCard>
  )
}
