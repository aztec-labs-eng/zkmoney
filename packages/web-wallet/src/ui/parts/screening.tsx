import { useCallback } from "react"
import { UNREAD, type ScreeningReason } from "@obsidion/front-core"
import { useLookup, useScreener, useScreenings, useStore } from "@obsidion/front-core/react"
import { useAnalytics } from "../../lib/analytics"
import { Opened } from "./useScreenFlow"

/** The flow a blocked verdict reports to analytics. */
export type ScreeningFlow = "deposit" | "withdraw" | "deposit-exit"

/** `error` means the verdict is unknown: gate flows on "compliant", never on "not blocked". */
export type ScreeningVerdict = {
  /** Lowercased, so callers compare against `input.toLowerCase()`. */
  address: string
  status: "screening" | "compliant" | "blocked" | "error"
  /** Set only when blocked and the policy attached one. */
  reason?: ScreeningReason
} | null

/**
 * Screen one address (the current field or account value) on the chain it sends from, the L1 when
 * `chainId` is unset, and hold the verdict only while it still matches — a stale verdict must never
 * clear a new address. Once it is answered, a later check of the same address, such as Confirm's,
 * shows here too. `late` once `waitMs` passes with no verdict.
 */
export function useScreenedAddress(
  address: string | null,
  opts: { debounceMs?: number; waitMs?: number; chainId?: number } = {},
) {
  const screener = useScreener()
  const screenings = useScreenings()
  const { chainId } = opts
  const onChain = useCallback((a: string) => screenings(a, chainId), [screenings, chainId])
  const asked = address?.trim().toLowerCase() || undefined
  const lookup = useLookup(asked, onChain, {
    delayMs: opts.debounceMs ?? 0,
    lateMs: opts.waitMs,
  })
  const held = useStore(asked && lookup.status === "answered" ? onChain(asked) : UNREAD)
  const answer =
    held.status === "ready" ? held.value : lookup.status === "answered" ? lookup.value : undefined
  const verdict: ScreeningVerdict = !asked
    ? null
    : answer
    ? answer.compliant
      ? { address: asked, status: "compliant" }
      : { address: asked, status: "blocked", reason: answer.reason }
    : { address: asked, status: lookup.status === "failed" ? "error" : "screening" }

  return {
    screener,
    verdict,
    cleared: verdict?.status === "compliant",
    late: lookup.status === "waiting" && lookup.late,
    rescreen: () => {
      if (asked) onChain(asked).refresh()
      lookup.retry()
    },
  }
}

/** Reports a blocked verdict's flow to analytics, never the address, once per address it shows for. */
export function ScreeningBlockedReport({
  address,
  flow,
}: {
  address: string
  flow: ScreeningFlow
}) {
  const analytics = useAnalytics()
  return <Opened key={address} fire={() => analytics.fireEvent("screening_blocked", { flow })} />
}

/**
 * The three-branch screening caption (checking / blocked / verify-failed with Retry). Showing a
 * blocked verdict reports it.
 */
export function ScreeningNotice({
  flow,
  verdict,
  checkingCopy,
  blockedFallback,
  errorCopy,
  onRetry,
  style,
}: {
  flow: ScreeningFlow
  verdict: ScreeningVerdict | null
  checkingCopy: string
  blockedFallback: string
  errorCopy: string
  onRetry: () => void
  style?: React.CSSProperties
}) {
  return (
    <div style={{ fontSize: 13, ...style }}>
      {(!verdict || verdict.status === "screening") && (
        <span style={{ color: "var(--text-secondary)" }}>{checkingCopy}</span>
      )}
      {verdict?.status === "blocked" && (
        <span style={{ color: "var(--accent-red, #e66)" }}>
          <ScreeningBlockedReport address={verdict.address} flow={flow} />
          {verdict.reason?.message ?? blockedFallback}
        </span>
      )}
      {verdict?.status === "error" && (
        <span style={{ color: "var(--text-secondary)" }}>
          {errorCopy}{" "}
          <span
            role="button"
            onClick={onRetry}
            style={{ color: "var(--accent-green, #6c9)", cursor: "pointer" }}
          >
            Retry
          </span>
        </span>
      )}
    </div>
  )
}
