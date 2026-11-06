import { useSyncExternalStore } from "react"
import {
  memoryStore,
  useStore,
  type BackupNudgePutOff,
  type BalanceView,
  type RecordSet,
} from "@obsidion/front-core"
import { backupPasskeySettingsEnabled } from "../../config/features"
import { backupRecordFor } from "../../platform/auth/WebPasskeyIdentityMap"
import { useSession } from "../../session/session"
import { savingsMoving, withdrawalInFlight } from "./backupPasskeyFacts"
import {
  backupNudge,
  backupSeenOnChain,
  homeNudge,
  type BackupNudge,
  type BackupNudgeFacts,
  type HomeNudge,
} from "./backupReminder"
import { useBackupRotation } from "./backupRotations"
import { awaitsApproval, useRotationDrives } from "./rotationDrive"

const NO_PUT_OFF = memoryStore<RecordSet<BackupNudgePutOff>>({
  records: [],
  loaded: true,
  failed: false,
}).readonly
const SHOWN = memoryStore(false).readonly

function useNudgeFacts(): BackupNudgeFacts {
  const session = useSession()
  const saved = useBackupRotation()
  const backupOnChain = useSyncExternalStore(backupSeenOnChain.subscribe, backupSeenOnChain.get)
  const { credentialId, passkeyMap } = useStore(session.device)
  return {
    enabled: backupPasskeySettingsEnabled && session.backupNudges !== null,
    record: credentialId ? backupRecordFor(passkeyMap, credentialId) : undefined,
    noAddSaved: saved === null,
    backupOnChain,
  }
}

/** The Settings card and badges for the session's account. */
export const useBackupNudge = (): BackupNudge | undefined => backupNudge(useNudgeFacts())

const mainBalance = ({ known, main }: BalanceView) => (known ? main?.atomic ?? 0n : undefined)

const putOffAt = ({ records, loaded, failed }: RecordSet<BackupNudgePutOff>) =>
  failed || !loaded ? "unread" : records[0]?.threshold ?? null

/** Home's card for the session's account. */
export function useHomeNudge(): HomeNudge | undefined {
  const session = useSession()
  const facts = useNudgeFacts()
  const nudges = session.backupNudges
  const withdrawals = useStore(session.withdrawals.list)
  const moves = useStore(session.savingsMoves.view)
  const drives = useRotationDrives()
  return homeNudge({
    ...facts,
    balance: useStore(session.balances.view, mainBalance),
    busy:
      !withdrawals.hydrated ||
      !moves.loaded ||
      moves.failed ||
      withdrawalInFlight(withdrawals.records) ||
      savingsMoving(moves.records, withdrawals.records),
    putOffAt: useStore(nudges?.putOff ?? NO_PUT_OFF, putOffAt),
    hiddenForPage: useStore(nudges?.hiddenForPage ?? SHOWN),
    awaitsApproval: [...drives.values()].some((drive) => awaitsApproval(drive) && !drive.approving),
  })
}
