import { useCallback, useState } from "react"
import { bestEffort } from "@obsidion/core/errors"
import {
  backupAddTiming,
  memoryStore,
  type BackupNudges,
  type Page,
  type ReadonlyStore,
  type RotationDriver,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { selectMoveUnfinished, type AccountHistory } from "./accountHistory"
import { fundingBlock, type BackupAddReleases } from "./backupAddTime"
import { useBackupAddRelease, useFundingRow } from "./useBackupAddTime"
import { savingsMoving, withdrawalInFlight } from "./backupPasskeyFacts"
import {
  backupNudge,
  homeNudge,
  mainBalance,
  type BackupNudge,
  type BackupNudgeFacts,
  type HomeNudge,
} from "../../backupPasskey/backupReminder"
import type { BackupReminder } from "./backupReminderState"
import { useBackupRotation } from "./useBackupRotations"
import { selectAddStep, type AddStep } from "./backupScreen"
import { useRotationDrive } from "./useRotationDrive"

/** The device's keys the nudges read: the session's passkey and the identity map it is recorded in. */
type NudgeDevice = { credentialId?: string | null; passkeyMap: string | null }

type NudgeSession = Pick<Session, "backupRotations"> & {
  backupNudges: BackupNudges | null
  page: Pick<Page, "platform"> & { backupReminder: BackupReminder }
  device: ReadonlyStore<NudgeDevice>
}

type AddStepSession = Pick<Session, "backupRotations" | "withdrawals" | "wallet"> & {
  backupAddRelease: BackupAddReleases
  rotationDriver: RotationDriver
  page: Pick<Page, "wallClock">
}

function useNudgeFacts(session: NudgeSession): BackupNudgeFacts {
  const saved = useBackupRotation(session)
  const backupOnChain = useStore(session.page.backupReminder.seenOnChain)
  const { identityMap } = session.page.platform
  // The session passkey's record. Kept per page, so the store's cache parses the map once per change.
  const sessionRecord = useCallback(
    ({ credentialId, passkeyMap }: NudgeDevice) =>
      credentialId ? identityMap.backupRecordFor(passkeyMap, credentialId) : undefined,
    [identityMap],
  )
  const record = useStore(session.device, sessionRecord)
  return {
    enabled: session.backupNudges !== null,
    record,
    noAddSaved: saved === null,
    backupOnChain,
  }
}

/** The session account's one-passkey classification, which Settings and the badges read. */
export const useBackupNudge = (session: NudgeSession): BackupNudge | undefined =>
  backupNudge(useNudgeFacts(session))

/**
 * The saved add's step, with the sheet's time left while the network works after paying; none in a
 * build without the add's card, which then reads nothing.
 */
function useAddStep(session: AddStepSession, enabled: boolean): AddStep | undefined {
  const { page } = session
  const saved = useBackupRotation(session)
  const record = typeof saved === "object" ? saved : null
  const drive = useRotationDrive(session, record?.owner ?? "")
  const funding = useFundingRow(session, record)
  const step = enabled ? selectAddStep(saved, { drive }) : undefined
  const network = step?.kind === "adding" && !step.delayed
  const [noClock] = useState(() => memoryStore(0).readonly)
  const now = useStore(network ? page.wallClock : noClock)
  // Only a paid add still on time has a countdown, so a late one stops reading the estimate.
  const timing = network && record ? backupAddTiming(record, now) : undefined
  const release = useBackupAddRelease(session, timing?.delayed === false, fundingBlock(funding))
  return network ? selectAddStep(saved, { drive, funding, release, now }) : step
}

/** Home's card for the session's account, and its "Not now". */
export function useHomeNudge(
  session: NudgeSession &
    AddStepSession &
    Pick<Session, "moves" | "balances"> & { accountHistory: ReadonlyStore<AccountHistory> },
): { nudge: HomeNudge | undefined; dismiss: () => void } {
  const nudges = session.backupNudges
  const [notPutOff] = useState(() => memoryStore<bigint | null | "unread">(null).readonly)
  const [shown] = useState(() => memoryStore(false).readonly)
  const withdrawals = useStore(session.withdrawals.list)
  const moves = useStore(session.moves.view)
  const nudge = homeNudge({
    ...useNudgeFacts(session),
    balance: useStore(session.balances.view, mainBalance),
    busy:
      !withdrawals.hydrated ||
      !moves.loaded ||
      moves.failed ||
      withdrawalInFlight(withdrawals.records) ||
      savingsMoving(moves.records, withdrawals.records),
    putOffAt: useStore(nudges?.putOffAt ?? notPutOff),
    hiddenForSession: useStore(nudges?.hiddenForSession ?? shown),
    add: useAddStep(session, nudges !== null),
    moveUnfinished: useStore(session.accountHistory, selectMoveUnfinished),
  })
  const dismiss = () => {
    if (nudge?.kind === "oneDevice") nudges?.hideForSession()
    if (nudge?.kind === "oneKey" && nudges)
      void bestEffort("unknown", nudges.putOffUntilAbove(nudge.threshold))
  }
  return { nudge, dismiss }
}
