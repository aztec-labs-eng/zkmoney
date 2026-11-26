import { useMemo, useState } from "react"
import { UNREAD } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  BACKUP_ADD_SHEET_COPY,
  currentDevicePosture,
  type BackupAddChoice,
} from "@obsidion/passkey-web"
import { InfoBox, SheetShell } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import { useSession } from "../../../../session/session"
import { backupAddSheetOptions } from "../../../identity/backupAddOptions"
import { BackupPlaceChoices } from "../../../identity/BackupPlaceChoices"
import { OnboardingCard } from "../../OnboardingCard"
import type { SignupPasskey } from "@obsidion/wallet-features/flows/onboarding/signupTransition"
import copy from "./SignupBackup.copy"
import { signupPasskeyManager } from "./signupPasskeyRow"

function lead(root: SignupPasskey, manager: string | undefined): string {
  if (root.securityKey) return copy.backup.leadKey
  if (manager) return fmt(copy.backup.leadManager, { manager })
  return copy.backup.leadDevice
}

/**
 * A3: where the backup lives, before the account derives. A laptop picks another device; a phone
 * goes straight to its own prompt. A backup in the sign-up passkey's own manager comes back here,
 * refused.
 */
export function BackupPickStep({
  root,
  refused,
  busy,
  onAdd,
  onBack,
  onClose,
}: {
  root: SignupPasskey
  refused: boolean
  busy: boolean
  onAdd: (choice?: BackupAddChoice) => void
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
  const selected = picked ?? place?.selected
  return (
    <OnboardingCard
      className="ww-modal--create"
      onBack={busy ? undefined : onBack}
      onClose={onClose}
    >
      <SheetShell
        hero="key"
        title={BACKUP_ADD_SHEET_COPY.pickerLabel}
        lead={lead(root, manager)}
        primary={{
          label: copy.backup.add,
          onClick: () => onAdd(selected),
          loading: busy,
          testId: "signup-backup-add",
        }}
      >
        {refused && (
          <InfoBox
            tone="alert"
            title={
              manager ? fmt(copy.backup.refusedTitle, { manager }) : copy.backup.refusedTitleUnnamed
            }
          >
            <span data-testid="signup-backup-refused">{copy.backup.refusedBody}</span>
          </InfoBox>
        )}
        {place && selected && (
          <BackupPlaceChoices
            options={place.options}
            selected={selected}
            onPick={setPicked}
            disabled={busy}
            labelOf={(o) =>
              o.id === "key" && root.securityKey ? copy.backup.anotherKey : undefined
            }
          />
        )}
      </SheetShell>
    </OnboardingCard>
  )
}
