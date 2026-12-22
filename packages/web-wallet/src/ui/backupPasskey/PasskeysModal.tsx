import { useRef, useState } from "react"
import { UNREAD, type QueryState } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import type { AccountKeys, Row } from "@obsidion/wallet-features/flows/backupPasskey/accountKeys"
import { BackupPasskeyHost } from "./BackupPasskeyHost/BackupPasskeyHost"
import { useAccountKeys } from "@obsidion/wallet-features/flows/backupPasskey/useAccountKeys"
import type { SheetFrom } from "@obsidion/wallet-features/flows/backupPasskey/backupFunnel"
import type { EntryAction } from "@obsidion/wallet-features/backupPasskey/backupPasskeyEntry"
import { useBackupRotation } from "@obsidion/wallet-features/flows/backupPasskey/useBackupRotations"
import {
  pendingRecord,
  selectSheetClose,
  type BackupKey,
  type KeysRead,
} from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import { useRotationDrive } from "@obsidion/wallet-features/flows/backupPasskey/useRotationDrive"
import { LeaveSheet } from "./screens/LeaveSheet/LeaveSheet"
import { Modal } from "../parts/Modal"
import copy from "./PasskeysModal.copy"
import { useSession } from "../../session/session"

type KeysState = QueryState<AccountKeys | "unverified">

const ROLES = { "Sign-up": "sign-up", "Backup": "backup", "Unknown key": "unknown" } as const

const backupKey = (row: Row, name?: string): BackupKey => ({
  pubkeyHex: row.pubkeyHex,
  role: ROLES[row.label],
  signsHere: row.signsHere,
  ...(name && { name }),
  ...(row.provider && { provider: row.provider }),
})

export function PasskeysModal({
  from,
  onClose,
  onAction,
}: {
  from?: SheetFrom
  onClose: () => void
  onAction?: (action: EntryAction) => void
}) {
  const session = useSession()
  const { device } = session
  const entry = useAccountKeys(session)
  const state: KeysState = useStore(entry ?? UNREAD)
  const names = useStore(device, (s) => s.passkeyNames)
  const [asked, setAsked] = useState<KeysState>()
  const readAgain = () => {
    if (!entry) return
    entry.refresh()
    setAsked(entry.get())
  }
  const settled =
    !(state.refreshing && (state.status === "failed" || state.error !== undefined)) &&
    state !== asked
  const keys: AccountKeys | "unreadable" | "unverified" | undefined = !entry
    ? "unreadable"
    : !settled || state.status === "pending"
    ? undefined
    : state.status === "failed" || state.error !== undefined
    ? "unreadable"
    : state.value
  const refreshing = settled && state.status === "ready" && state.refreshing

  const saved = useBackupRotation(session, typeof keys === "object" ? keys.owner : undefined)
  const read: KeysRead =
    typeof keys === "object"
      ? {
          keys: keys.rows.map((row) => backupKey(row, names[row.pubkeyHex])),
          count: keys.authKeyCount,
        }
      : keys
  const record = pendingRecord(read, saved)
  const drive = useRotationDrive(session.backupRotation, record?.owner ?? "")
  const closing = selectSheetClose(record, useStore(session.operations.view), drive)
  const [leaving, setLeaving] = useState(false)
  if (leaving && closing !== "asks") setLeaving(false)
  const finish = useRef<() => void>(undefined)
  const close =
    closing === "asks"
      ? () => setLeaving(true)
      : closing === "finishes"
      ? () => {
          finish.current?.()
          onClose()
        }
      : onClose

  return (
    <>
      <Modal
        variant="create"
        label={copy.title}
        onClose={close}
        closeOnBackdrop={closing === "closes" || closing === "finishes"}
        className="ww-feedback"
      >
        <div className="ww-passkeys__host">
          <BackupPasskeyHost
            keys={read}
            {...(typeof keys === "object" && { owner: keys.owner })}
            {...(refreshing && { refreshing })}
            {...(onAction && { onAction })}
            onReadKeys={readAgain}
            onClose={close}
            finish={finish}
            {...(from && { from })}
          />
        </div>
      </Modal>
      {leaving && (
        <LeaveSheet
          kind="leave"
          phase={record?.phase}
          onStay={() => setLeaving(false)}
          onConfirm={onClose}
        />
      )}
    </>
  )
}
