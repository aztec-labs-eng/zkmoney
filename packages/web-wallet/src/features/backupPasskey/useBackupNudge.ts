import { backupAddTiming, memoryStore, useStore, type BalanceView } from "@obsidion/front-core"
import { backupPasskeySettingsEnabled } from "../../config/features"
import { useSession } from "../../session/session"
import { selectMoveUnfinished } from "./accountHistory"
import { fundingBlock, useBackupAddRelease, useFundingRow } from "./backupAddTime"
import { useBackupRotation } from "./backupRotations"
import { selectAddStep, selectHomeNudge, type AddStep, type HomeNudge } from "./backupScreen"
import { useRotationDrive } from "./rotationDrive"

const NO_CLOCK = memoryStore(0).readonly

/** Main Account's balance once the session knows it. */
export const mainBalance = ({ known, main }: BalanceView) =>
  known ? main?.atomic ?? 0n : undefined

/**
 * The saved add's step, with the sheet's time left while the network works after paying; none in a
 * build without the add, which then reads nothing.
 */
function useAddStep(enabled: boolean): AddStep | undefined {
  const { page } = useSession()
  const saved = useBackupRotation()
  const record = typeof saved === "object" ? saved : null
  const drive = useRotationDrive(record?.owner ?? "")
  const funding = useFundingRow(record)
  const step = enabled ? selectAddStep(saved, { drive }) : undefined
  const network = step?.kind === "adding" && !step.delayed
  const now = useStore(network ? page.wallClock : NO_CLOCK)
  // Only a paid add still on time has a countdown, so a late one stops reading the estimate.
  const timing = network && record ? backupAddTiming(record, now) : undefined
  const release = useBackupAddRelease(timing?.delayed === false, fundingBlock(funding))
  return network ? selectAddStep(saved, { drive, funding, release, now }) : step
}

/** Home's card for the session's account. Account history moves funds in every build. */
export function useHomeNudge(): HomeNudge | undefined {
  const session = useSession()
  return selectHomeNudge(
    useAddStep(backupPasskeySettingsEnabled && session.backupRotations !== null),
    useStore(session.accountHistory, selectMoveUnfinished),
  )
}
