import { useCallback, useMemo } from "react"
import {
  serviceStatus,
  UNREAD,
  type After,
  type BackupLinkHold,
  type Page,
  type PaylinkRecord,
  type QueryState,
  type ReadonlyStore,
  type RecordSet,
  type Session,
} from "@obsidion/front-core/headless"
import { useAfter, useStore } from "@obsidion/front-core/react"
import { gatedLinks } from "../../backupPasskey/backupEntryGate"
import { upgradeMovedFunds, type oldVersionHoldings } from "../migration/oldVersionBalance"
import type { CheckedLock, UpgradeLockPage } from "../migration/upgradeLock"
import { upgradeRunUnfinished } from "../../migration/upgradeState"
import { useUpgradeStatus } from "../migration/useMigrationDialog"
import {
  chainFacts,
  savingsMoving,
  selectBackupLinks,
  unadoptedBurns,
  withdrawalInFlight,
  type ChainReads,
  type EntryFacts,
} from "./backupPasskeyFacts"
import type { PaylinkSweep } from "../paylink/paylinkTasks"

type LinksSession = Pick<Session, "operations"> & {
  paylinkSweep: Omit<PaylinkSweep, "task">
  page: Pick<Page, "networkId" | "wallClock">
  reads: { open: ReadonlyStore<RecordSet<PaylinkRecord>> }
}

function useBackupLinks(
  session: LinksSession,
  account: string | undefined,
  token: string | undefined,
): { open: PaylinkRecord[]; hold?: BackupLinkHold } | "unreadable" | undefined {
  const rescanned = useStore(session.paylinkSweep.rescanned)
  const network = useStore(session.page.networkId)
  // The links still in escrow, once loaded: a link not yet read is not "none".
  const links = useStore(session.reads.open)
  const ops = useStore(session.operations.view)
  // Ticks, so an expiry or a closing cancel window changes the hold while the sheet stays open.
  const { wallClock } = session.page
  const nowSec = Math.floor(useStore(wallClock) / 1000)
  return useMemo(
    () => selectBackupLinks(rescanned, links, ops, { account, network, token, nowSec }),
    [rescanned, links, ops, account, network, token, nowSec],
  )
}

/** A fresh device has a Savings move it has no record of only once the replay rebuilds its burn. */
const READ_AFTER: After = { firstBalance: true, movesReplayed: true }

/** The chain's read as the entry shows it: checking while it reads, again included. */
const chainRead = (s: QueryState<ChainReads & { token: string }>) =>
  s.status === "pending" || s.refreshing
    ? "checking"
    : s.status === "failed" || s.error !== undefined
    ? "unreadable"
    : s.value

/**
 * The entry's facts for the signed-in account, while `active`: the chain's read once the device has
 * synced, whenever Main's balance changes and on `refresh`; the rest kept current and gated by
 * `gatedLinks`. `refresh` also starts a paylink rescan. Saved Savings moves that do not read stay
 * unreadable until the page reloads. The caller reads what the old versions hold and the upgrade
 * lock's state.
 */
export function useBackupEntryFacts(
  session: LinksSession &
    Pick<
      Session,
      | "wallet"
      | "contractService"
      | "identity"
      | "milestones"
      | "moves"
      | "balances"
      | "withdrawals"
      | "backupChainReads"
    > & { page: UpgradeLockPage },
  active: boolean,
  {
    holdings,
    upgrade,
  }: {
    holdings: Pick<
      ReturnType<typeof oldVersionHoldings>,
      "pending" | "total" | "recordedMain" | "recordedSavings"
    >
    upgrade: CheckedLock["state"]
  },
): {
  facts: "checking" | "unreadable" | EntryFacts
  refresh: () => void
} {
  const withdrawals = useStore(session.withdrawals.list)
  const wallet = useStore(session.wallet, serviceStatus)
  const contracts = useStore(session.contractService, serviceStatus)
  const built = wallet === "ready" && contracts === "ready"
  const identity = useStore(session.identity, (s) => s.value?.address)
  const upgradeState = useUpgradeStatus().state
  const synced = useAfter(session.milestones, READ_AFTER)
  const moves = useStore(session.moves.view)
  // A deposit landing while Passkeys is open changes the spend shape, so the chain is read again.
  const balance = useStore(session.balances.view, (view) => view.main?.atomic)
  const reads =
    active && built && synced && identity ? session.backupChainReads(identity, balance) : undefined
  const chain = useStore(reads ?? UNREAD, chainRead)
  const links = useBackupLinks(
    session,
    identity,
    typeof chain === "string" ? undefined : chain.token,
  )
  const sweep = session.paylinkSweep
  const refresh = useCallback(() => {
    reads?.refresh()
    sweep.recheck()
  }, [reads, sweep])
  if (typeof chain === "string") return { facts: chain, refresh }
  const open = gatedLinks({
    links,
    adopted: unadoptedBurns(moves.records, withdrawals.records) === 0,
    moves,
    withdrawalsHydrated: withdrawals.hydrated,
    holdingsPending: holdings.pending,
    synced,
  })
  if (typeof open === "string") return { facts: open, refresh }
  return {
    facts: {
      ...chainFacts({ ...chain, refunds: open.open.map((row) => row.amountAtomic) }),
      links: open.open.length,
      ...(open.hold && { linkHold: open.hold }),
      savingsMoving: savingsMoving(moves.records, withdrawals.records),
      withdrawalInFlight: withdrawalInFlight(moves.records, withdrawals.records),
      // Home leaves out recorded funds of an account current only by its L1 record, but the add
      // must still wait while a check offers to move them.
      historicBalance:
        holdings.total > 0n ||
        upgrade === "held" ||
        (!!identity &&
          upgradeMovedFunds(session.page, identity) === true &&
          holdings.recordedMain + holdings.recordedSavings > 0n),
      upgradeUnfinished: upgradeRunUnfinished(upgradeState, upgrade),
    },
    refresh,
  }
}
