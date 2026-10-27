import { useEffect, useMemo, useState } from "react"
import {
  BalanceStorage,
  balanceScope,
  goldUsdValue,
  useAccountContext,
  useAztecContext,
  useCachedRecords,
} from "@obsidion/front-core"
import type { GoldUsdPriceRead } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { getGold, goldToken, readGoldPrice, useGoldAvailable } from "./goldGateway"

/** How often the gold price is read while a Gold surface is mounted. */
export const GOLD_PRICE_INTERVAL_MS = 60_000

export interface GoldView {
  /** Undefined until the deployment is read; false where it has no Gold. */
  available?: boolean
  /** The gold token, e.g. `XAUt`, and its decimals; undefined until read. */
  token?: { address: string; l2Token: string; symbol: string; decimals: number }
  /** The private balance the wallet's sync last read, in base units; undefined until read. */
  balance?: bigint
  /** Undefined until read; null while the price cannot be read, as when the feed is stale. */
  price?: GoldUsdPriceRead | null
  /** The balance's USD value, 18 decimals; undefined without a balance or a price. */
  value?: bigint
}

/** Gold for a screen: the balance the sync keeps in the balance store, and its USD value at the feature's price. */
export function useGold(): GoldView {
  const found = useGoldAvailable()
  const [checked, setChecked] = useState(false)
  const available = found || (checked ? false : undefined)
  const { currentNetwork } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const [token, setToken] = useState<GoldView["token"]>()
  useEffect(() => {
    let live = true
    const config = getConfig()
    void getGold(config)
      .then(async (gold) => {
        if (!gold) return
        const meta = await goldToken(config)
        if (live) setToken({ address: gold.tuple.token, l2Token: gold.tuple.l2Token, ...meta })
      })
      .then(
        () => live && setChecked(true),
        (err: unknown) => console.warn("[gold] token unread:", err),
      )
    return () => {
      live = false
    }
  }, [found])

  const [price, setPrice] = useState<GoldUsdPriceRead | null>()
  useEffect(() => {
    if (!available) return
    let live = true
    const read = () =>
      readGoldPrice().then(
        (next) => live && setPrice(next),
        (err: unknown) => {
          console.warn("[gold] price unread:", err)
          if (live) setPrice((prev) => prev ?? null)
        },
      )
    void read()
    const timer = setInterval(() => void read(), GOLD_PRICE_INTERVAL_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [available])

  const { records } = useCachedRecords(useMemo(() => BalanceStorage.get(), []))
  const scope =
    currentNetwork && obsidionAccount
      ? balanceScope(currentNetwork.type, obsidionAccount.getCompleteAddress().toString())
      : undefined
  const record =
    token && scope
      ? records.find(
          (r) => r.scope === scope && r.tokenAddress.toLowerCase() === token.l2Token.toLowerCase(),
        )
      : undefined
  const balance = useMemo(() => {
    try {
      return record ? BigInt(record.balance) : undefined
    } catch {
      return undefined
    }
  }, [record])
  const value =
    balance !== undefined && price && token
      ? goldUsdValue(balance, price.usdPerToken, token.decimals)
      : undefined
  return { available, token, balance, price, value }
}
