import { useId, useMemo, useState } from "react"
import { UNREAD } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  BACKUP_ADD_SHEET_COPY,
  currentDevicePosture,
  type BackupAddChoice,
} from "@obsidion/passkey-web"
import { ChoiceCard, Icon, InfoBox, SheetShell } from "@obsidion/web-ds"
import { fmt } from "../../../../../lib/fmt"
import { useSession } from "../../../../../session/session"
import { backupAddSheetOptions } from "../../../../../platform/auth/backupAddOptions"
import { OnboardingCard } from "../../../OnboardingCard"
import { panelCopy } from "@obsidion/wallet-features/backupPasskey/backupPasskeyCopy"
import type {
  SignupBackupRefusal,
  SignupPasskey,
} from "@obsidion/wallet-features/flows/onboarding/signupTransition"
import copy from "@obsidion/wallet-features/onboarding/steps/SignupBackup/SignupBackup.copy"
import styles from "./BackupPickStep.module.css"
import { signupPasskeyManager } from "../signupPasskeyRow"

function lead(root: SignupPasskey, manager: string | undefined): string {
  if (root.securityKey) return copy.backup.leadKey
  if (manager) return fmt(copy.backup.leadManager, { manager })
  return copy.backup.leadDevice
}

function created(root: SignupPasskey, manager: string | undefined): string {
  if (root.securityKey) return copy.backup.createdOnKey
  return manager ? fmt(copy.backup.createdIn, { manager }) : copy.backup.created
}

/**
 * A3: where the backup lives, before the account derives. A laptop picks another device; a phone
 * goes straight to its own prompt. A backup in the sign-up passkey's own manager, or one whose
 * credential id no backup key can carry, comes back here, refused.
 */
export function BackupPickStep({
  root,
  refused,
  busy,
  onAdd,
  onSkip,
  onBack,
  onClose,
}: {
  root: SignupPasskey
  refused: SignupBackupRefusal | undefined
  busy: boolean
  onAdd: (choice?: BackupAddChoice) => void
  onSkip: () => void
  onBack: () => void
  onClose?: () => void
}) {
  const { page } = useSession()
  const laptop = currentDevicePosture() === "laptop"
  const reachRead = useStore(laptop ? page.phoneReach : UNREAD)
  const reach = reachRead.status === "ready" ? reachRead.value : undefined
  const manager = signupPasskeyManager(root)
  const place = useMemo(
    () =>
      reach
        ? backupAddSheetOptions({ reach, ...(manager && { signUpManager: manager }) })
        : undefined,
    [reach, manager],
  )
  const [picked, setPicked] = useState<BackupAddChoice>()
  const group = useId()
  const selected = picked ?? place?.selected
  return (
    <OnboardingCard onBack={busy ? undefined : onBack} onClose={onClose}>
      <SheetShell
        hero="key"
        title={copy.backup.title}
        lead={lead(root, manager)}
        primary={{
          label: copy.backup.add,
          onClick: () => onAdd(selected),
          loading: busy,
          testId: "signup-backup-add",
        }}
        secondary={{
          label: copy.backup.skip,
          onClick: onSkip,
          disabled: busy,
          testId: "signup-backup-skip",
        }}
      >
        {refused === "credential-too-long" ? (
          <InfoBox tone="alert">
            <span data-testid="signup-backup-too-long">{panelCopy.credentialIdTooLong}</span>
          </InfoBox>
        ) : refused === "same-manager" ? (
          <InfoBox
            tone="alert"
            title={
              manager ? fmt(copy.backup.refusedTitle, { manager }) : copy.backup.refusedTitleUnnamed
            }
          >
            <span data-testid="signup-backup-refused">{copy.backup.refusedBody}</span>
          </InfoBox>
        ) : (
          <p className={`zkm-type-body-sm ${styles.done}`}>
            <Icon name="check-circle-fill" size={14} />
            {created(root, manager)}
          </p>
        )}
        {place && selected && (
          <div role="radiogroup" aria-label={copy.backup.title} className={styles.choices}>
            {place.options.map((o) => (
              <ChoiceCard
                key={o.id}
                name={group}
                value={o.id}
                checked={o.id === selected}
                onChange={() => setPicked(o.id)}
                label={o.id === "key" && root.securityKey ? copy.backup.anotherKey : o.label}
                description={o.description}
                {...(o.badge && { badge: BACKUP_ADD_SHEET_COPY[o.badge] })}
                disabled={busy}
              />
            ))}
          </div>
        )}
        <p className={`zkm-type-caption ${styles.later}`}>{copy.backup.later}</p>
      </SheetShell>
    </OnboardingCard>
  )
}
