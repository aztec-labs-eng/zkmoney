import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react"
import { useBalance } from "@obsidion/front-core"
import { deviceStorage } from "../../platform/storage/rollupStorage"
import { loadWalletIdentity } from "../identity/walletIdentity"
import {
  deposit,
  EMPTY_EARN,
  liveBalance,
  loadEarn,
  saveEarn,
  setIncludeCents,
  setMonthlyTopUp,
  settle,
  tick,
  totalRewards,
  withdraw,
  type EarnState,
} from "./earnLedger"

const listeners = new Set<() => void>()
const notify = () => {
  for (const listener of [...listeners]) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Snapshots are compared by identity; the serialized form is stable between writes. */
let cache: { key: string; raw: string | null; state: EarnState } | undefined
function read(address: string): EarnState {
  const raw = deviceStorage.getItem("webwallet.earn")
  if (cache && cache.key === address && cache.raw === raw) return cache.state
  const state = loadEarn(deviceStorage, address)
  cache = { key: address, raw, state }
  return state
}

function write(address: string, state: EarnState) {
  saveEarn(deviceStorage, address, state)
  notify()
}

/** The Home side of the ledger: the wallet balance less what this simulation has moved out. */
export type EarnView = {
  state: EarnState
  /** Dollars in Earn right now, growth included. */
  earnBalance: number
  totalRewards: number
  /** What Home has left to move. */
  homeBalance: number
  /** Home's loose cents, the amount a sweep would move. */
  homeCents: number
  now: number
  addFunds: (amount: number, monthly?: number) => void
  withdrawFunds: (amount: number) => void
  toggleIncludeCents: (on: boolean) => void
}

/** A clock that ticks only while something is invested, so the sub-cent digits move. */
function useEarnClock(running: boolean, intervalMs = 120): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(id)
  }, [running, intervalMs])
  return now
}

export function useEarn(): EarnView {
  const address = loadWalletIdentity()?.address ?? "anonymous"
  const stored = useSyncExternalStore(subscribe, () => read(address))
  const { walletBalance, balanceKnown } = useBalance()
  const wallet = balanceKnown ? Number(walletBalance) : 0
  const now = useEarnClock(stored.balance > 0)

  // Home is the wallet less the principal this ledger holds, so the two cards agree.
  const principal = Math.max(stored.balance - totalRewards(stored, stored.accruedAt), 0)
  const homeBalance = Math.max(wallet - principal, 0)
  const homeCents = Math.round((homeBalance % 1) * 100) / 100

  useEffect(() => {
    const next = tick(stored, Date.now(), homeBalance)
    if (next !== stored) write(address, next)
  }, [address, stored, homeBalance])

  const addFunds = useCallback(
    (amount: number, monthly = 0) => {
      const at = Date.now()
      let next = deposit(stored, amount, at)
      if (monthly !== stored.monthlyTopUp) next = setMonthlyTopUp(next, monthly, at)
      write(address, next)
    },
    [address, stored],
  )
  const withdrawFunds = useCallback(
    (amount: number) => write(address, withdraw(stored, amount, Date.now())),
    [address, stored],
  )
  const toggleIncludeCents = useCallback(
    (on: boolean) => write(address, setIncludeCents(stored, on, homeCents, Date.now())),
    [address, stored, homeCents],
  )

  return useMemo(
    () => ({
      state: stored,
      earnBalance: liveBalance(stored, now),
      totalRewards: totalRewards(stored, now),
      homeBalance,
      homeCents,
      now,
      addFunds,
      withdrawFunds,
      toggleIncludeCents,
    }),
    [stored, now, homeBalance, homeCents, addFunds, withdrawFunds, toggleIncludeCents],
  )
}

export { EMPTY_EARN, settle }
