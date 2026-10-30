import { useCallback, useEffect, useMemo, useState } from "react"
import {
  fundingFits,
  isOpenCreatorLink,
  isSavingsMoveSettled,
  memoryStore,
  planMove,
  SavingsFeeError,
  unreadDeposits,
  useAfter,
  useCachedRecords,
  useStore,
  WITHDRAWAL_TERMINAL_PHASES,
  type After,
  type ChunkFit,
  type PaylinkTransaction,
  type ResourceState,
  type SavingsMoveRecord,
  type SavingsSource,
  type WithdrawalRecord,
  useResource,
} from "@obsidion/front-core"
import {
  type ContractService,
  fundingAmount,
  readBridgeDestination,
  readSpendShape,
  RotationRouteNotLiveError,
  type FundingAmount,
  type ObsidionWallet,
  type SpendShape,
} from "@obsidion/sdk"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Address } from "viem"
import { getConfig } from "../../config/env"
import { getWebOxideToken } from "../../config/classArtifacts"
import { getFeeTokenBridgeTuple, l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { useSession } from "../../platform/session"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { useOldVersionHoldings } from "../migration/oldVersionBalance"
import { useUpgradeLock } from "../migration/upgradeLock"
import { unlockedSessionKeys } from "../onboarding/registrationResume"
import { rescanPaylinks, usePaylinksRescanned } from "../paylink/paylinkRescanState"
import { getSavingsTuple } from "../savings/savingsGateway"
import { getSavingsMoveStore } from "../savings/savingsMoveStore"
import { currentTxAmountCap } from "../token/oxideToken"
import { useWithdrawals } from "../withdraw/useWithdrawals"

/** What the entry reads off the chain before it can be pressed. */
export interface ChainFacts {
  routeLive: boolean
  balance: bigint
  fundingAmount: bigint
  chunk: ChunkFit
  /** A move plan exists over the balance. */
  plan: boolean
  /** How many sponsored sends the move takes, at most. */
  moves: number
  savingsHeld: boolean
}

// The deposit set is read by the move itself; here a balance held in deposits makes the plan an
// upper bound.
export function chainFacts(input: {
  funding: FundingAmount | undefined
  shape: SpendShape
  cap: bigint
  savingsHeld?: boolean
}): ChainFacts {
  const { funding, shape, cap, savingsHeld = false } = input
  const amount = funding?.amount ?? 0n
  const deposits = unreadDeposits(shape)
  let moves = 0
  let plan = false
  try {
    moves = planMove(shape, cap, deposits).m
    plan = true
  } catch {
    // No plan over this balance and cap; the entry says so.
  }
  return {
    routeLive: funding !== undefined,
    balance: shape.balance,
    fundingAmount: amount,
    chunk: fundingFits(amount, cap, shape, deposits),
    plan,
    moves,
    savingsHeld,
  }
}

/**
 * Whether `shares` are worth moving out of Savings. Shares whose move would not cover its fees can
 * never leave Savings, so they never block the add.
 */
export async function savingsWorthMoving(
  shares: bigint,
  quoteOut: (shares: bigint) => Promise<unknown>,
): Promise<boolean> {
  if (shares === 0n) return false
  return quoteOut(shares).then(
    () => true,
    (err: unknown) => {
      if (err instanceof SavingsFeeError) return false
      throw err
    },
  )
}

async function readSavingsHeld(
  wallet: ObsidionWallet,
  contractService: ContractService,
  savings: SavingsSource,
  owner: AztecAddress,
): Promise<boolean> {
  const tuple = await getSavingsTuple(getConfig())
  if (!tuple) return false
  const token = await getWebOxideToken(wallet, contractService, requireTupleField(tuple, "l2Token"))
  const { balance } = await readSpendShape(wallet, token, owner)
  return savingsWorthMoving(balance, (shares) => savings.quote("out", shares))
}

/** `savings` is the session's Savings, null where the deployment has none. */
export async function readChainFacts(
  wallet: ObsidionWallet,
  contractService: ContractService,
  savings: SavingsSource | null,
): Promise<ChainFacts> {
  const keys = await unlockedSessionKeys(wallet)
  if (!keys) throw new Error("wallet locked")
  const config = getConfig()
  const client = l1PublicClient(config)
  const envTuple = await getFeeTokenBridgeTuple(config)
  const [tuple, token] = await Promise.all([
    readBridgeDestination(client, envTuple),
    getWebOxideToken(wallet, contractService, requireTupleField(envTuple, "l2Token")),
  ])
  const owner = keys.account.getAddress()
  const [funding, shape, cap, savingsHeld] = await Promise.all([
    fundingAmount(client, {
      tuple,
      plainWithdrawalExecutor: requireTupleField(envTuple, "plainWithdrawalExecutor") as Address,
      proverTip: 0n,
    }).catch((err: unknown) => {
      if (err instanceof RotationRouteNotLiveError) return undefined
      throw err
    }),
    readSpendShape(wallet, token, owner),
    currentTxAmountCap(),
    savings ? readSavingsHeld(wallet, contractService, savings, owner) : false,
  ])
  return chainFacts({ funding, shape, cap, savingsHeld })
}

/**
 * Whether `account` holds an open paylink, kept current with the stored rows. Undefined until this
 * page's rescan has rebuilt every link the account made; `unreadable` while the latest pass failed
 * or deferred a link.
 */
function useOpenLink(account: string | undefined): boolean | "unreadable" | undefined {
  const rescanned = usePaylinksRescanned(account)
  const network = useResource(useSession().wallet)?.networkId
  // The links still in escrow, once loaded: a link not yet read is not "none".
  const rows = useStore(useSession().reads.open)
  const open =
    !!account &&
    rows.records.some((row) => isOpenCreatorLink(row as PaylinkTransaction, account, network))
  if (rescanned === false || rows.failed) return "unreadable"
  return rescanned && rows.loaded ? open : undefined
}

/** Whether a withdrawal of this wallet's is still on its way. */
export const withdrawalInFlight = (records: readonly Pick<WithdrawalRecord, "phase">[]) =>
  records.some((record) => !WITHDRAWAL_TERMINAL_PHASES.has(record.phase))

/**
 * Whether a Savings move has yet to land. A move whose burn failed funded nothing, and one stranded
 * on an old version can't finish here, so waiting on either would block the add for good.
 */
export function savingsMoving(
  moves: readonly SavingsMoveRecord[],
  burns: readonly WithdrawalRecord[],
): boolean {
  const byId = new Map(burns.map((burn) => [burn.localId, burn]))
  return moves.some((move) => !isSavingsMoveSettled(move, byId.get(move.withdrawalLocalId)))
}

export type EntryFacts = ChainFacts & {
  savingsMoving: boolean
  withdrawalInFlight: boolean
  openLink: boolean
  /** Money on an old version still to move, or an upgrade not yet finished here. */
  historicBalance: boolean
}

/** A session with no wallet has no Savings to read. */
const NO_SAVINGS = memoryStore<ResourceState<SavingsSource | null>>({
  status: "ready",
  value: null,
}).readonly

/** A fresh device stores a Savings move it has no record of only once the replay adopts it. */
const READ_AFTER: After = { firstBalance: true, movesReplayed: true }

/**
 * The entry's facts for the signed-in account: the chain's read once the device has synced, and
 * again on `refresh`; the rest kept current. `checking` while they are read, `unreadable` when a
 * read failed; `refresh` also starts a paylink rescan.
 */
export function useBackupEntryFacts(
  wallet: ObsidionWallet | undefined,
  contractService: ContractService | null,
  active: boolean,
): { facts: "checking" | "unreadable" | EntryFacts; refresh: () => void } {
  const [chain, setChain] = useState<"checking" | "unreadable" | ChainFacts>("checking")
  const [run, setRun] = useState(0)
  const withdrawals = useWithdrawals()
  const holdings = useOldVersionHoldings()
  const identity = loadWalletIdentity()?.address
  const upgrade = useUpgradeLock(identity).state
  const openLink = useOpenLink(identity)
  const { savings: savingsResource, milestones } = useSession()
  const synced = useAfter(milestones, READ_AFTER)
  const savings = useStore(savingsResource ?? NO_SAVINGS)
  const source = savings.status === "ready" ? savings.value : undefined
  const savingsMoves = useCachedRecords(useMemo(getSavingsMoveStore, []))
  useEffect(() => {
    if (!active || !wallet || !contractService || !synced || source === undefined) return
    let stale = false
    setChain("checking")
    readChainFacts(wallet, contractService, source).then(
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
  }, [active, wallet, contractService, synced, source, run])
  const refresh = useCallback(() => {
    setRun((n) => n + 1)
    rescanPaylinks()
    if (savingsResource?.get().status === "failed") savingsResource.retry()
  }, [savingsResource])
  if (savings.status === "failed") return { facts: "unreadable", refresh }
  // The last read is stale while Savings rebuilds.
  if (!synced || source === undefined) return { facts: "checking", refresh }
  if (typeof chain === "string") return { facts: chain, refresh }
  if (openLink === "unreadable") return { facts: "unreadable", refresh }
  if (!withdrawals.hydrated || holdings.pending || openLink === undefined || !savingsMoves.hydrated)
    return { facts: "checking", refresh }
  return {
    facts: {
      ...chain,
      openLink,
      savingsMoving: savingsMoving(savingsMoves.records, withdrawals.records),
      withdrawalInFlight: withdrawalInFlight(withdrawals.records),
      historicBalance: holdings.total > 0n || upgrade === "held",
    },
    refresh,
  }
}
