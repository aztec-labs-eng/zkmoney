/** Process manually: the user sends the account update no relayer sent. */
import { useEffect, useSyncExternalStore } from "react"
import type { MetadataMigrationRecord } from "@obsidion/front-core"
import { ConfirmationSheetDetailRow } from "@obsidion/web-ds"
import { getConfig, l1ChainFor } from "../../config/env"
import { showReportableError } from "../../errors/errorModal"
import { failureCode, fireEvent } from "../../lib/analytics"
import { createExternalState } from "../../lib/externalState"
import { cutoverAccount } from "../cutover/account"
import { ManualExitSheet } from "../withdraw/ManualExitSheet"
import type { createWebMetadataMigration } from "./createWebMetadataMigration"
import { selfSendRecordUpdate } from "./recordUpdateSelfSend"

const EXPLAINER =
  "No relayer has sent your account update to Ethereum. You can send it yourself and pay the gas instead of waiting for one to pick it up."

interface RecordUpdateExit {
  record: MetadataMigrationRecord
  /** This version's registration run, which sends the update. */
  registration: () => ReturnType<typeof createWebMetadataMigration>
}

const shown = createExternalState<RecordUpdateExit | null>(null)

/** Opens the sheet, which stays until the user closes it, whatever screen the run moves to. */
export function openRecordUpdateExit(exit: RecordUpdateExit): void {
  shown.set(exit)
}

/** Mounted once beside the routes. */
export function RecordUpdateExitHost() {
  const exit = useSyncExternalStore(shown.subscribe, shown.get)
  // A sign-out unmounts the host; the next session starts with no sheet.
  useEffect(() => () => shown.set(null), [])
  return exit && <RecordUpdateExitModal {...exit} onClose={() => shown.set(null)} />
}

function RecordUpdateExitModal({
  record,
  registration,
  onClose,
}: RecordUpdateExit & { onClose: () => void }) {
  const config = getConfig()
  const tag = cutoverAccount()?.tag
  return (
    <ManualExitSheet
      label="Account update recovery"
      title="Account update taking too long"
      doneTitle="Account updated"
      explainer={EXPLAINER}
      facts={
        <>
          {tag && <ConfirmationSheetDetailRow label="Account" value={`@${tag}`} />}
          <ConfirmationSheetDetailRow label="Network" value={l1ChainFor(config.l1ChainId).name} />
        </>
      }
      buttonTitle="Process manually"
      run={(opts) => selfSendRecordUpdate(registration, record, opts)}
      onError={(e) => {
        fireEvent("action_failed", { action: "migration:self-record-update", code: failureCode(e) })
        showReportableError(e, "migration:self-record-update", { title: "Update failed" })
      }}
      done="Your account update is on Ethereum."
      onClose={onClose}
    />
  )
}
