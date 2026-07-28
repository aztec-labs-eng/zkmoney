import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useAztecContext, useContractServiceContext } from "@obsidion/front-core"
import type { SIPADepositRecord } from "@obsidion/front-core"
import { createSipaDepositGateway, formatTokenAmount } from "./sipaGateway"

/** How often to poll for swept deposits + balance while a wallet tab is open. */
const SYNC_INTERVAL_MS = 12_000

export interface SipaDepositsState {
  /** Spendable balance, display-formatted with the token's decimals. */
  balanceDisplay: string
  tokenSymbol: string
  records: SIPADepositRecord[]
  syncing: boolean
  /** Force a discovery/claim pass + balance refresh now. */
  refresh: () => void
}

/**
 * Drives the browser SIPA deposit loop: discovery (once) + a claim sync pass on
 * an interval, tracking the resulting balance. Sync is a no-op while the wallet
 * is locked (the claim path needs the unlocked key), so a refreshed session
 * starts crediting deposits as soon as the first action unlocks it.
 */
export function useSipaDeposits(): SipaDepositsState {
  const { obsidionWallet } = useAztecContext()
  const { contractService } = useContractServiceContext()
  const walletRef = useRef(obsidionWallet)
  walletRef.current = obsidionWallet
  const contractServiceRef = useRef(contractService)
  contractServiceRef.current = contractService
  const gateway = useMemo(
    () => createSipaDepositGateway(() => walletRef.current, () => contractServiceRef.current ?? undefined),
    [],
  )

  const [balanceRaw, setBalanceRaw] = useState(0n)
  const [meta, setMeta] = useState({ symbol: "", decimals: 18 })
  const [records, setRecords] = useState<SIPADepositRecord[]>(() => gateway.records())
  const [syncing, setSyncing] = useState(false)
  const [tick, setTick] = useState(0)

  useEffect(() => gateway.subscribe(setRecords), [gateway])

  useEffect(() => {
    let cancelled = false
    gateway
      .tokenMeta()
      .then((m) => !cancelled && setMeta(m))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [gateway])

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>

    const runOnce = async () => {
      setSyncing(true)
      try {
        await gateway.sync()
        const bal = await gateway.balance()
        if (!cancelled) setBalanceRaw(bal)
      } catch (e) {
        console.warn("[sipaDeposits] sync/balance failed (will retry):", e)
      } finally {
        if (!cancelled) setSyncing(false)
        if (!cancelled) timer = setTimeout(runOnce, SYNC_INTERVAL_MS)
      }
    }
    runOnce()

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
    // `tick` re-arms the loop immediately on a manual refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gateway, tick])

  const refresh = useCallback(() => setTick((t) => t + 1), [])

  return {
    balanceDisplay: formatTokenAmount(balanceRaw, meta.decimals),
    tokenSymbol: meta.symbol,
    records,
    syncing,
    refresh,
  }
}
