import { useCallback, useEffect, useState } from "react"
import {
  fundingFits,
  getActiveNetworkId,
  isOpenCreatorLink,
  planMove,
  unreadDeposits,
  useStore,
  WITHDRAWAL_TERMINAL_PHASES,
  type ChunkFit,
  type PaylinkTransaction,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import {
  ContractService,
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
import { usePaylinksRescanned } from "../paylink/paylinkRescanState"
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
}

// The deposit set is read by the move itself; here a balance held in deposits makes the plan an
// upper bound.
export function chainFacts(input: {
  funding: FundingAmount | undefined
  shape: SpendShape
  cap: bigint
}): ChainFacts {
  const { funding, shape, cap } = input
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
  }
}

export async function readChainFacts(
  wallet: ObsidionWallet,
  contractService: ContractService,
  account: AztecAddress,
): Promise<ChainFacts> {
  const config = getConfig()
  const client = l1PublicClient(config)
  const envTuple = await getFeeTokenBridgeTuple(config)
  const [tuple, token] = await Promise.all([
    readBridgeDestination(client, envTuple),
    getWebOxideToken(wallet, contractService, requireTupleField(envTuple, "l2Token")),
  ])
  const [funding, shape, cap] = await Promise.all([
    fundingAmount(client, {
      tuple,
      plainWithdrawalExecutor: requireTupleField(envTuple, "plainWithdrawalExecutor") as Address,
      proverTip: 0n,
    }).catch((err: unknown) => {
      if (err instanceof RotationRouteNotLiveError) return undefined
      throw err
    }),
    readSpendShape(wallet, token, account),
    currentTxAmountCap(),
  ])
  return chainFacts({ funding, shape, cap })
}

/** The session account's chain facts, with the account they were read for. */
async function readAccountFacts(
  wallet: ObsidionWallet,
  contractService: ContractService,
): Promise<ChainFacts & { account: string }> {
  const keys = await unlockedSessionKeys(wallet)
  if (!keys) throw new Error("wallet locked")
  const account = keys.account.getAddress()
  return {
    ...(await readChainFacts(wallet, contractService, account)),
    account: account.toString(),
  }
}

/**
 * Whether `account` holds an open paylink, kept current with the stored rows: undefined until this
 * page's rescan has rebuilt every link the account made.
 */
export function useOpenLink(account: string | undefined): boolean | undefined {
  const rescanned = usePaylinksRescanned(account)
  const network = getActiveNetworkId()
  const open = useStore(
    useSession().activity.rows,
    (rows) =>
      !!account &&
      rows.some((row) => isOpenCreatorLink(row as PaylinkTransaction, account, network)),
  )
  return account && rescanned ? open : undefined
}

/** Whether a withdrawal of this wallet's is still on its way. */
export const withdrawalInFlight = (records: readonly Pick<WithdrawalRecord, "phase">[]) =>
  records.some((record) => !WITHDRAWAL_TERMINAL_PHASES.has(record.phase))

export type EntryFacts = ChainFacts & {
  withdrawalInFlight: boolean
  openLink: boolean
  /** Money on an old version still to move, or an upgrade not yet finished here. */
  historicBalance: boolean
}

/**
 * The entry's facts for the signed-in account, read once per mount and again on `refresh`:
 * `checking` while they are read, `unreadable` when a read failed.
 */
export function useBackupEntryFacts(
  wallet: ObsidionWallet | undefined,
  contractService: ContractService | null,
  active: boolean,
): { facts: "checking" | "unreadable" | EntryFacts; refresh: () => void } {
  const [chain, setChain] = useState<
    "checking" | "unreadable" | (ChainFacts & { account: string })
  >("checking")
  const [run, setRun] = useState(0)
  const withdrawals = useWithdrawals()
  const holdings = useOldVersionHoldings()
  const upgrade = useUpgradeLock(loadWalletIdentity()?.address).state
  useEffect(() => {
    if (!active || !wallet || !contractService) return
    let stale = false
    setChain("checking")
    readAccountFacts(wallet, contractService).then(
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
  }, [active, wallet, contractService, run])
  const refresh = useCallback(() => setRun((n) => n + 1), [])
  const openLink = useOpenLink(typeof chain === "object" ? chain.account : undefined)
  if (typeof chain === "string") return { facts: chain, refresh }
  if (!withdrawals.hydrated || holdings.pending || openLink === undefined) {
    return { facts: "checking", refresh }
  }
  const { account: _account, ...facts } = chain
  return {
    facts: {
      ...facts,
      openLink,
      withdrawalInFlight: withdrawalInFlight(withdrawals.records),
      historicBalance: holdings.total > 0n || upgrade === "held",
    },
    refresh,
  }
}
