/**
 * useXmtpPeerLabel — reverse-resolve an XMTP Ethereum address to a peer
 * label (tag or truncated-address fallback) via ens-gateway `/resolve-xmtp`.
 *
 * Results are cached in-memory with a 10-minute TTL so the Messages inbox
 * does not pay a network round-trip per render, and so rapid bucket toggles
 * do not re-query the same addresses. Cache is process-lifetime only —
 * intentional: a fresh app launch re-validates, and users can tolerate a
 * one-time miss per address per session.
 *
 * 404 (non-Obsidion peer) and transient network failures both fall through
 * to the `kind: "address"` shape so rendering never blocks on the label.
 */

import { useEffect, useRef, useState } from "react"

import { ROLLUP_ID } from "../config"
import { EnsGatewayXmtpClient } from "../backend/xmtp/EnsGatewayXmtpClient"
import { logger } from "@obsidion/front-core"

export type PeerLabel =
  | { kind: "tag"; display: string; tag: string; l2Address: string; xmtpAddress: string }
  | { kind: "address"; display: string; xmtpAddress: string }

const CACHE_TTL_MS = 10 * 60 * 1000

interface CacheEntry {
  label: PeerLabel
  expiresAt: number
}

const cache = new Map<string, CacheEntry>()

export function truncateAddress(address: string): string {
  if (!address || address.length < 10) return address
  return `${address.slice(0, 6)}…${address.slice(-4)}`
}

/** Test-only: wipe the in-memory label cache. */
export function __resetPeerLabelCacheForTests(): void {
  cache.clear()
}

export function useXmtpPeerLabel(xmtpAddress: string | undefined): PeerLabel | null {
  const [label, setLabel] = useState<PeerLabel | null>(() =>
    xmtpAddress ? readCache(xmtpAddress) : null,
  )
  const lastAddressRef = useRef<string | undefined>(undefined)

  useEffect(() => {
    if (!xmtpAddress) {
      setLabel(null)
      lastAddressRef.current = undefined
      return
    }
    const key = xmtpAddress.toLowerCase()
    lastAddressRef.current = key

    const cached = readCache(key)
    if (cached) {
      setLabel(cached)
      return
    }

    // Optimistic placeholder so the UI always has something to render.
    setLabel({ kind: "address", display: truncateAddress(xmtpAddress), xmtpAddress })

    const client = new EnsGatewayXmtpClient()
    let cancelled = false

    void (async () => {
      const resolved = await client
        .resolveByXmtpAddress(xmtpAddress, ROLLUP_ID)
        .catch((err) => {
          logger.warn("[useXmtpPeerLabel] resolve failed:", err)
          return null
        })
      if (cancelled || lastAddressRef.current !== key) return

      const next: PeerLabel = resolved
        ? {
            kind: "tag",
            display: `@${resolved.tag}`,
            tag: resolved.tag,
            l2Address: resolved.l2Address,
            xmtpAddress: resolved.xmtpAddress,
          }
        : { kind: "address", display: truncateAddress(xmtpAddress), xmtpAddress }
      writeCache(key, next)
      setLabel(next)
    })()

    return () => {
      cancelled = true
    }
  }, [xmtpAddress])

  return label
}

function readCache(address: string): PeerLabel | null {
  const key = address.toLowerCase()
  const entry = cache.get(key)
  if (!entry) return null
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key)
    return null
  }
  return entry.label
}

function writeCache(address: string, label: PeerLabel): void {
  cache.set(address.toLowerCase(), {
    label,
    expiresAt: Date.now() + CACHE_TTL_MS,
  })
}
