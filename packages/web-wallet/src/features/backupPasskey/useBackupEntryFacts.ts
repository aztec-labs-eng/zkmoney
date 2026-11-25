import { useCallback, useEffect, useMemo, useState } from "react"
import {
  serviceStatus,
  type After,
  type BackupLinkHold,
  type PaylinkRecord,
} from "@obsidion/front-core"
import { useAfter, useStore } from "@obsidion/front-core/react"
import { gatedLinks } from "@obsidion/wallet-features/backupPasskey/backupEntryGate"
import { useSession } from "../../session/session"
import { useOldVersionHoldings } from "../migration/useOldVersionHoldings"
import { upgradeMovedFunds } from "@obsidion/wallet-features/flows/migration/oldVersionBalance"
import { useUpgradeLock } from "../migration/useUpgradeLock"
import { useWithdrawals } from "../withdraw/useWithdrawals"
import {
  chainFacts,
  readChainReads,
  savingsMoving,
  selectBackupLinks,
  unadoptedBurns,
  withdrawalInFlight,
  type ChainReads,
  type EntryFacts,
} from "@obsidion/wallet-features/flows/backupPasskey/backupPasskeyFacts"

function useBackupLinks(
  account: string | undefined,
  token: string | undefined,
): { open: PaylinkRecord[]; hold?: BackupLinkHold } | "unreadable" | undefined {
  const rescanned = useStore(useSession().paylinkSweep.rescanned)
  const network = useStore(useSession().page.networkId)
  // The links still in escrow, once loaded: a link not yet read is not "none".
  const links = useStore(useSession().reads.open)
  const ops = useStore(useSession().operations.view)
  // Ticks, so an expiry or a closing cancel window changes the hold while the sheet stays open.
  const { wallClock } = useSession().page
  const nowSec = Math.floor(useStore(wallClock) / 1000)
  return useMemo(
    () => selectBackupLinks(rescanned, links, ops, { account, network, token, nowSec }),
    [rescanned, links, ops, account, network, token, nowSec],
  )
}

/** A fresh device has a Savings move it has no record of only once the replay rebuilds its burn. */
const READ_AFTER: After = { firstBalance: true, movesReplayed: true }

/**
 * The entry's facts for the signed-in account: the chain's read once the device has synced,
 * whenever Main's balance changes and on `refresh`; the rest kept current and gated by
 * `gatedLinks`. `refresh` also starts a paylink rescan. Saved Savings moves that do not read stay
 * unreadable until the page reloads.
 */
export function useBackupEntryFacts(active: boolean): {
  facts: "checking" | "unreadable" | EntryFacts
  refresh: () => void
} {
  const [chain, setChain] = useState<"checking" | "unreadable" | (ChainReads & { token: string })>(
    "checking",
  )
  const [run, setRun] = useState(0)
  const withdrawals = useWithdrawals()
  const holdings = useOldVersionHoldings()
  const session = useSession()
  const wallet = useStore(session.wallet, serviceStatus)
  const contracts = useStore(session.contractService, serviceStatus)
  const built = wallet === "ready" && contracts === "ready"
  const identity = useStore(useSession().identity, (s) => s.value?.address)
  const upgrade = useUpgradeLock(identity).state
  const links = useBackupLinks(identity, typeof chain === "string" ? undefined : chain.token)
  const synced = useAfter(useSession().milestones, READ_AFTER)
  const moves = useStore(useSession().moves.view)
  // A deposit landing while Passkeys is open changes the spend shape, so the chain is read again.
  const balance = useStore(useSession().balances.view, (view) => view.main?.atomic)
  // eslint-disable-next-line local/effect-hook -- ZKM-1944
  useEffect(() => {
    if (!active || !built || !synced) return
    let stale = false
    setChain("checking")
    readChainReads(session).then(
      (facts) => {
        if (!stale) setChain(facts)
      },
      (err: unknown) => {
        console.warn("[backup passkey] entry facts read failed", err)
        if (!stale) setChain("unreadable")
      },
    )
    return () => {
      stale = true
    }
  }, [active, session, built, synced, run, balance])
  const sweep = useSession().paylinkSweep
  const refresh = useCallback(() => {
    setRun((n) => n + 1)
    sweep.recheck()
  }, [sweep])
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
      withdrawalInFlight: withdrawalInFlight(withdrawals.records),
      // Home leaves out recorded funds of an account current only by its L1 record, but the add
      // must still wait while a check offers to move them.
      historicBalance:
        holdings.total > 0n ||
        upgrade === "held" ||
        (!!identity &&
          upgradeMovedFunds(session.page, identity) === true &&
          holdings.recordedMain + holdings.recordedSavings > 0n),
    },
    refresh,
  }
}
