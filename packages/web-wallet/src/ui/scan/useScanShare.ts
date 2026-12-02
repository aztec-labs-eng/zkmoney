import { useCallback, useRef, useState } from "react"
import type { ScanDestination, ScanResult } from "@obsidion/wallet-features/scan/scanHandoff"
import { scanShareShows, type ScanShareOpening } from "@obsidion/wallet-features/scan/scanShare"
import { useDomEffect } from "../parts/useDomEffect"

interface Session extends ScanShareOpening {
  id: number
  opener: HTMLElement | null
}
interface Options {
  routeKey: string
  identityKey?: string
  scanAvailable: boolean
  fallback: () => HTMLElement | null
  resolve: (payload: string) => Promise<ScanResult>
  onDestination: (destination: ScanDestination) => void
}

/** The shell's one scanner opening, held while its route, identity and Scan availability hold. */
export function useScanShare(options: Options) {
  const latest = useRef(options)
  latest.current = options
  const sequence = useRef(0)
  const current = useRef<Session | null>(null)
  const focusAfterClose = useRef<{ opener: HTMLElement | null; routeKey: string } | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const visible = session && scanShareShows(session, options) ? session : null
  const publish = useCallback((value: Session | null) => {
    current.current = value
    setSession(value)
  }, [])

  // A lapsed opening is dropped while rendering, so it can't show again when its inputs return.
  if (session && !visible) setSession(null)
  useDomEffect(() => {
    if (visible) return
    const lapsed = current.current
    if (lapsed) {
      current.current = null
      focusAfterClose.current = { opener: lapsed.opener, routeKey: lapsed.routeKey }
    }
    if (!focusAfterClose.current) return
    const request = focusAfterClose.current
    focusAfterClose.current = null
    if (request.routeKey !== latest.current.routeKey || document.querySelector("dialog[open]"))
      return
    const opener = request.opener
    const target =
      opener?.isConnected && opener.getClientRects().length ? opener : latest.current.fallback()
    target?.focus({ preventScroll: true })
  }, [visible])

  const open = useCallback(
    (opener: HTMLElement | null) => {
      if (!latest.current.scanAvailable) return
      focusAfterClose.current = null
      publish({
        id: ++sequence.current,
        opener,
        routeKey: latest.current.routeKey,
        identityKey: latest.current.identityKey,
      })
    },
    [publish],
  )
  const active = (id: number) => {
    const value = current.current
    return value?.id === id && scanShareShows(value, latest.current) ? value : null
  }
  const close = (id: number) => {
    const value = active(id)
    if (!value) return
    focusAfterClose.current = { opener: value.opener, routeKey: value.routeKey }
    publish(null)
  }
  const resolve = async (id: number, payload: string): Promise<ScanResult> => {
    if (!active(id)) return { kind: "error", code: "locked" }
    const result = await latest.current.resolve(payload)
    return active(id) ? result : { kind: "error", code: "closed" }
  }
  const destination = (id: number, value: ScanDestination) => {
    if (!active(id)) return
    // Invalidate old close callbacks before navigation; a late Close never refocuses the opener.
    focusAfterClose.current = null
    publish(null)
    latest.current.onDestination(value)
  }

  return { session: visible, open, close, resolve, destination }
}
