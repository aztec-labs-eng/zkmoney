import { useCallback } from "react"
import type { ScreeningReason } from "@obsidion/front-core"
import { useLookup, useScreener, useScreenings } from "@obsidion/front-core/react"
import { useAnalytics } from "../../lib/analytics"
import copy from "./screening.copy"
import { Opened } from "./useScreenFlow"

export type ScreeningFlow = "deposit" | "withdraw" | "deposit-exit" | "past-user"

export type ScreeningVerdict = {
  address: string
  status: "screening" | "compliant" | "blocked" | "error"
  reason?: ScreeningReason
} | null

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
  const verdict: ScreeningVerdict = !asked
    ? null
    : lookup.status === "answered"
    ? lookup.value.compliant
      ? { address: asked, status: "compliant" }
      : { address: asked, status: "blocked", reason: lookup.value.reason }
    : { address: asked, status: lookup.status === "failed" ? "error" : "screening" }

  return {
    screener,
    verdict,
    cleared: verdict?.status === "compliant",
    late: lookup.status === "waiting" && lookup.late,
    rescreen: lookup.retry,
  }
}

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
            {copy.retry}
          </span>
        </span>
      )}
    </div>
  )
}
