/**
 * The wait on a connected wallet's signing prompt. The request cannot be withdrawn once sent, so a
 * stalled sheet offers a way back to its form while the wallet keeps the request open, and refuses
 * a second request until the wallet answers the first.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from "react"

export const WALLET_PROMPT_STALL_MS = 30_000

const OPEN_MESSAGE =
  "Your wallet still has the previous request open. Approve or reject it there first."

/** A new request was asked for while the wallet still holds the previous one. */
export class WalletPromptOpenError extends Error {
  constructor() {
    super(OPEN_MESSAGE)
    this.name = "WalletPromptOpenError"
  }
}

/** True once `waiting` has held for `ms` without a break. */
export function useWalletPromptStall(waiting: boolean, ms = WALLET_PROMPT_STALL_MS): boolean {
  const [stalled, setStalled] = useState(false)
  useEffect(() => {
    if (!waiting) {
      setStalled(false)
      return
    }
    const timer = setTimeout(() => setStalled(true), ms)
    return () => clearTimeout(timer)
  }, [waiting, ms])
  return waiting && stalled
}

export type WalletPromptToken = number

export interface WalletPrompt {
  /** Opens the sheet's one request; throws `WalletPromptOpenError` while the previous one is open. */
  begin: () => WalletPromptToken
  /** The wallet answered. A token `begin` never issued is ignored. */
  settle: (token?: WalletPromptToken) => void
  /** The sheet stops waiting; the request stays open in the wallet until it answers. */
  cancel: () => void
  /** Whether the sheet left before this request's outcome arrived. */
  cancelled: (token?: WalletPromptToken) => boolean
  /** A request is begun and not yet answered. */
  open: boolean
  /** The refusal for a new request while the wallet holds one the sheet stopped waiting on. */
  openElsewhere: string | undefined
}

/** One in-flight wallet request for a sheet. */
export function useWalletPrompt(): WalletPrompt {
  const current = useRef<{ token: WalletPromptToken; abandoned: boolean } | undefined>(undefined)
  const issued = useRef(0)
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const begin = useCallback(() => {
    if (current.current) throw new WalletPromptOpenError()
    const token = ++issued.current
    current.current = { token, abandoned: false }
    rerender()
    return token
  }, [])
  const settle = useCallback((token?: WalletPromptToken) => {
    if (token === undefined || current.current?.token !== token) return
    current.current = undefined
    rerender()
  }, [])
  const cancel = useCallback(() => {
    if (!current.current) return
    current.current.abandoned = true
    rerender()
  }, [])
  const cancelled = useCallback(
    (token?: WalletPromptToken) =>
      token !== undefined && current.current?.token === token && current.current.abandoned,
    [],
  )
  return {
    begin,
    settle,
    cancel,
    cancelled,
    open: current.current !== undefined,
    openElsewhere: current.current?.abandoned ? OPEN_MESSAGE : undefined,
  }
}

/** The stall note under a sheet's wallet stage, with the way back to its form. */
export function WalletPromptNote({
  walletName,
  onCancel,
}: {
  walletName?: string | null
  onCancel?: () => void
}) {
  return (
    <p className="ww-sheet__note" role="status" data-testid="wallet-prompt-stall">
      Still waiting for {walletName ?? "your wallet"}. Open it to approve the request, or cancel and
      try again.
      {onCancel && (
        <>
          {" "}
          <button type="button" className="zkm-btn-reset ww-deposit__link" onClick={onCancel}>
            Cancel
          </button>
        </>
      )}
    </p>
  )
}
