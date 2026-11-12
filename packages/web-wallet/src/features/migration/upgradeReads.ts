/**
 * The upgrade check's side on a session: Home's marks, the holdings writes, the lock, prices and
 * this browser's registrations.
 */
import { loadRecords, type BalanceStore } from "@obsidion/front-core"
import type { Session } from "../../session/session"
import { sharePriceAt } from "../savings/savingsLine"
import {
  markOldHoldingsRead,
  oldHoldingsRead,
  setOldVersionDestinations,
  upgradeMovedFunds,
  writeOldHoldings,
} from "./oldVersionBalance"
import type { UpgradeReads } from "./upgradeCheck"
import { checkUpgradeLock, releaseUpgradeLock } from "./upgradeLock"

/** What the check's **Tasks** read and write on `session`, beside the reads the session builds. */
export function upgradeReads(
  session: Pick<Session, "page" | "milestones" | "upgradeLocks" | "registrations">,
  balances: Pick<BalanceStore, "write">,
  reads: Pick<
    UpgradeReads,
    "wallet" | "account" | "handle" | "probe" | "quote" | "registration" | "rail" | "record"
  >,
): UpgradeReads {
  const { config, chain, now } = session.page
  return {
    ...reads,
    sharePrice: (portal, signal) => sharePriceAt(chain, portal, signal),
    writeHoldings: (source, account, held) =>
      writeOldHoldings(config, balances, source, account, held),
    registeredHere: async (account) =>
      (await loadRecords(session.registrations.view)).some(
        (r) => r.l2Address.toLowerCase() === account.toLowerCase(),
      ),
    progress: (done, total) => session.milestones.progress("oldVersions", done, total),
    marks: {
      destinations: (scan) =>
        setOldVersionDestinations(config, scan.current.portal, scan.destinations),
      holdingsRead: (account) => markOldHoldingsRead(config, account),
      holdingsKnown: (account) => oldHoldingsRead(config, account),
      movedFunds: (account) => upgradeMovedFunds(config, account),
    },
    readLock: (account, listed) => checkUpgradeLock(session, account, listed),
    releaseLock: (account, listed, signal) => releaseUpgradeLock(session, account, listed, signal),
    now,
  }
}
