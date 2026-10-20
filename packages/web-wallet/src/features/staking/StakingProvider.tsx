import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useCachedRecords,
  useContractServiceContext,
  type StakingPosition,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { getWithdrawalStore } from "../withdraw/withdrawGateway"
import { createStakingSource, getStakingTuple, stakeRecords } from "./stakingGateway"
import { createUnstakeSource, type UnstakeView } from "./unstakeGateway"
import { hasUnstakeStack } from "@obsidion/front-core"
import { StakingContext } from "./stakingState"

/** How often the position is read while the wallet is open. */
const POSITION_INTERVAL_MS = 60_000

const settled = (record: WithdrawalRecord) =>
  record.phase === "done" || record.phase === "failed" || record.phase === "recovered"

/** Composes the staking source once the deployment, wallet, account and DAI token service are up. */
export function WebStakingProvider({ children }: { children: ReactNode }) {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const [tuple, setTuple] = useState<OxideEnvTuple | null>(null)
  const [position, setPosition] = useState<StakingPosition | null>(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let cancelled = false
    getStakingTuple().then(
      (found) => !cancelled && setTuple(found ?? null),
      (err) => console.warn("[staking] the deployment could not be read:", err),
    )
    return () => {
      cancelled = true
    }
  }, [])

  const source = useMemo(
    () =>
      tuple && obsidionWallet && obsidionAccount && tokenService && contractService
        ? createStakingSource(
            { wallet: obsidionWallet, account: obsidionAccount, contractService, tokenService },
            tuple,
          )
        : null,
    [tuple, obsidionWallet, obsidionAccount, tokenService, contractService],
  )

  const unstaking = useMemo(
    () =>
      source &&
      tuple &&
      hasUnstakeStack(tuple) &&
      obsidionWallet &&
      obsidionAccount &&
      tokenService &&
      contractService
        ? createUnstakeSource(
            { wallet: obsidionWallet, account: obsidionAccount, contractService, tokenService },
            tuple,
            source.stakingAccount,
          )
        : null,
    [source, tuple, obsidionWallet, obsidionAccount, tokenService, contractService],
  )
  const [unstakes, setUnstakes] = useState<UnstakeView[]>([])
  const [waitDays, setWaitDays] = useState<number>()
  useEffect(() => {
    let cancelled = false
    unstaking?.waitDays().then((days) => !cancelled && setWaitDays(days))
    return () => {
      cancelled = true
    }
  }, [unstaking])
  const { records } = useCachedRecords(useMemo(getWithdrawalStore, []))
  const stakes = stakeRecords(records)
  const pending = stakes.filter((record) => !settled(record))
  const finished = stakes.filter((record) => record.phase === "done").length
  const refresh = useCallback(() => setTick((n) => n + 1), [])

  useEffect(() => {
    if (!source) return
    let cancelled = false
    const read = () =>
      source.read().then(
        (next) => !cancelled && setPosition(next),
        (err) => console.warn("[staking] position read failed:", err),
      )
    void read()
    const timer = setInterval(read, POSITION_INTERVAL_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
    // A stake that lands changes the position: read again then.
  }, [source, finished, tick])

  useEffect(() => {
    if (!unstaking) return
    let cancelled = false
    const sync = () =>
      unstaking.sync().then(
        (next) =>
          !cancelled &&
          setUnstakes([...next].sort((a, b) => b.record.startTime - a.record.startTime)),
        (err) => console.warn("[staking] unstake sync failed:", err),
      )
    void sync()
    const timer = setInterval(sync, POSITION_INTERVAL_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [unstaking, tick])

  return (
    <StakingContext.Provider
      value={{ source, unstaking, unstakes, waitDays, position, pending, refresh }}
    >
      {children}
    </StakingContext.Provider>
  )
}
