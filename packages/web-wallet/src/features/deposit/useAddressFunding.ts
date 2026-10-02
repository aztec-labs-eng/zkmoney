import { useCallback, useEffect, useRef, useState } from "react"
import type { Address } from "viem"
import { readSipaHolding, type SipaFundingToken } from "@obsidion/front-core"
import type { WebWalletConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"

/** What an address holds, read on a cadence and on demand. */
export interface AddressFunding {
  /** The largest balance across the watched tokens, in the first token's units. */
  balance: bigint
  /** The token holding `balance`, once there is one. */
  token?: Address
  /** When the last read landed, epoch ms. */
  lastCheckedAt?: number
  /** A Check again read is out. */
  checking: boolean
  /** The last read failed. */
  error: boolean
  /** Reads now, outside the cadence. */
  checkNow: () => void
}

interface Observed {
  at: string
  balance: bigint
  token?: Address
  lastCheckedAt?: number
  error: boolean
}

/**
 * The one balance watcher behind every screen that waits on an L1 address: the deposit sheet and
 * the registration sheet read through here. Presentation only: the sync loop and the registration
 * machine keep their own custody reads. What counts as funded is the caller's call.
 */
export function useAddressFunding({
  config,
  address,
  tokens,
  intervalMs,
  enabled = true,
}: {
  config: WebWalletConfig
  address?: Address
  /** The tokens the address may be funded in, the settlement token first. */
  tokens?: readonly [SipaFundingToken, ...SipaFundingToken[]]
  intervalMs: number
  enabled?: boolean
}): AddressFunding {
  const [observed, setObserved] = useState<Observed>()
  const [checking, setChecking] = useState(false)
  // Read at read time, so neither a rebuilt token list nor a rebuilt config re-arms the cadence.
  const inputs = useRef({ config, tokens })
  inputs.current = { config, tokens }
  const at =
    enabled && address && tokens
      ? `${address}:${tokens.map((t) => t.address.toLowerCase()).join(",")}`
      : undefined
  const readRef = useRef<(() => Promise<void>) | undefined>(undefined)
  useEffect(() => {
    if (!at || !address) return
    let live = true
    const read = async () => {
      try {
        const { config, tokens } = inputs.current
        const holding = await readSipaHolding(l1PublicClient(config), address, tokens!)
        if (!live) return
        const balance = holding.status.scaledBalance
        setObserved({
          at,
          balance,
          token: balance > 0n ? holding.token.address : undefined,
          lastCheckedAt: Date.now(),
          error: false,
        })
      } catch (err) {
        if (!live) return
        console.warn("[deposit] balance read failed:", err)
        setObserved((prev) =>
          prev?.at === at ? { ...prev, error: true } : { at, balance: 0n, error: true },
        )
      }
    }
    readRef.current = read
    void read()
    const timer = setInterval(() => void read(), intervalMs)
    return () => {
      live = false
      readRef.current = undefined
      clearInterval(timer)
    }
  }, [address, at, intervalMs])
  const checkNow = useCallback(() => {
    const read = readRef.current
    if (!read || checking) return
    setChecking(true)
    void read().finally(() => setChecking(false))
  }, [checking])
  // Never carry one address's reads to the next.
  const current = observed?.at === at ? observed : undefined
  return {
    balance: current?.balance ?? 0n,
    token: current?.token,
    lastCheckedAt: current?.lastCheckedAt,
    checking,
    error: current?.error ?? false,
    checkNow,
  }
}
