import { useMemo, useState } from "react"
import { UNREAD } from "@zkmoney/front-core"
import { useStore } from "@zkmoney/front-core/react"
import {
  BACKUP_ADD_SHEET_COPY,
  currentDevicePosture,
  type BackupAddChoice,
} from "@zkmoney/passkey-web"
import { InfoBox, SheetShell } from "@zkmoney/design-system"
import type {
  SignupBackupRefusal,
  SignupPasskey,
} from "@zkmoney/wallet-features/flows/onboarding/signupTransition"
import copy from "@zkmoney/wallet-features/onboarding/steps/SignupBackup/SignupBackup.copy"
import { fmt } from "../../../../../lib/fmt"
import { useSession } from "../../../../../session/session"
import { backupAddSheetOptions } from "../../../../../platform/auth/backupAddOptions"
import { BackupPlaceChoices } from "../../../../identity/BackupPlaceChoices/BackupPlaceChoices"
import { PasskeyRefusal, type RouteRefusal } from "../../../../identity/PasskeyRefusal"
import { OnboardingCard } from "../../../OnboardingCard"
import { signupPasskeyManager } from "../signupPasskeyRow"

function lead(root: SignupPasskey, manager: string | undefined): string {
  if (root.securityKey) return copy.backup.leadKey
  // A device-bound passkey, such as Windows Hello's, is lost with the device.
  if (manager && !root.deviceBound) return fmt(copy.backup.leadManager, { manager })
  return copy.backup.leadDevice
}

/**
 * A3: where the backup lives, before the account derives. A laptop picks another device; a phone,
 * with nothing to pick, names the tag and goes on to its own prompt. A backup in the sign-up
 * passkey's own manager, or one whose credential id no backup key can carry, comes back here,
 * refused; any other refused backup shows the refusal card, whose one way on is the picker again.
 * Any other failed add shows its `error` here, and Add tries again.
 */
export function BackupPickStep({
  root,
  tag,
  refused,
  refusal,
  error,
  busy,
  onAdd,
  onBack,
  onChooseAgain,
  onClose,
}: {
  root: SignupPasskey
  /** Bare tag the backup is for, named on a phone's sheet. */
  tag: string
  refused: SignupBackupRefusal | undefined
  refusal?: RouteRefusal
  /** Why the last add failed, as words. */
  error?: string
  busy: boolean
  onAdd: (choice?: BackupAddChoice) => void
  onBack: () => void
  onChooseAgain: () => void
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
        ? backupAddSheetOptions({ reach, ...(root.aaguid && { signUpAaguid: root.aaguid }) })
        : undefined,
    [reach, root.aaguid],
  )
  const [picked, setPicked] = useState<BackupAddChoice>()
  const selected = picked ?? place?.selected
  if (refusal)
    return (
      <OnboardingCard className="ww-modal--create" onBack={onChooseAgain} onClose={onClose}>
        <PasskeyRefusal
          error={refusal}
          primary={{
            title: copy.backup.chooseAnother,
            onClick: onChooseAgain,
            testId: "signup-backup-choose-again",
          }}
          reportContext="onboarding"
          testId="signup-backup-refusal"
        />
      </OnboardingCard>
    )
  return (
    <OnboardingCard
      className="ww-modal--create"
      onBack={busy ? undefined : onBack}
      onClose={onClose}
    >
      <SheetShell
        hero="key"
        title={laptop ? BACKUP_ADD_SHEET_COPY.pickerLabel : copy.backup.createTitle}
        lead={
          laptop ? (
            lead(root, manager)
          ) : (
            <span className="ww-tag-pill ww-tag-pill--sm">
              <strong>@{tag}</strong>
              <span>{copy.backup.domain}</span>
            </span>
          )
        }
        primary={{
          label: copy.backup.add,
          onClick: () => onAdd(selected),
          loading: busy,
          testId: "signup-backup-add",
        }}
      >
        {refused === "credential-too-long" ? (
          <InfoBox tone="alert">
            <span data-testid="signup-backup-too-long">{copy.backup.tooLong}</span>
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
        ) : null}
        {error && (
          <InfoBox tone="alert">
            <span role="alert" data-testid="signup-backup-error">
              {error}
            </span>
          </InfoBox>
        )}
        {place && selected && (
          <BackupPlaceChoices
            place={place}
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
