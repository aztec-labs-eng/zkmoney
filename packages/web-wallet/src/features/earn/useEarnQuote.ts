/**
 * The port's quote for what a sheet has typed. Typing settles for a moment before the adapter is
 * asked (a real rail prices against chain reads), and only the answer to the latest input is ever
 * shown: an older read that lands late is dropped, never rendered over a newer amount.
 */
import { useEffect, useState } from "react"
import type { Address } from "viem"
import type { EarnMoveKind, EarnQuote, EarnService } from "@obsidion/front-core"

export const EARN_QUOTE_DEBOUNCE_MS = 250
export const EARN_QUOTE_ERROR = "Couldn't price this move. Try again."

export interface EarnQuoteState {
  /** The quote for the current input; null with nothing typed, while pending or after a failure. */
  quote: EarnQuote | null
  /** An input is typed and its quote has not landed yet. */
  pending: boolean
  /** Why the last read failed, for the current input only. */
  error?: string
}

/** One request per distinct input: a re-render with the same amount asks the adapter nothing. */
function requestKey(kind: EarnMoveKind, inputAtomic: bigint, recipient?: Address): string {
  return `${kind}:${inputAtomic.toString()}:${recipient ?? ""}`
}

/**
 * `inputAtomic` is the port's input for `kind` (DAI for a stake, shares for an exit) in base units;
 * null or a non-positive amount asks for nothing and reads as no quote, not pending.
 */
export function useEarnQuote(
  service: EarnService,
  kind: EarnMoveKind,
  inputAtomic: bigint | null,
  recipient?: Address,
  debounceMs: number = EARN_QUOTE_DEBOUNCE_MS,
): EarnQuoteState {
  const key =
    inputAtomic !== null && inputAtomic > 0n ? requestKey(kind, inputAtomic, recipient) : null
  const [landed, setLanded] = useState<{ key: string; quote: EarnQuote | null; error?: string }>()

  useEffect(() => {
    if (key === null || inputAtomic === null) return
    let live = true
    const timer = setTimeout(() => {
      service.quote(kind, inputAtomic, recipient).then(
        (quote) => {
          if (live) setLanded({ key, quote })
        },
        () => {
          if (live) setLanded({ key, quote: null, error: EARN_QUOTE_ERROR })
        },
      )
    }, debounceMs)
    // A newer input, or the sheet closing, drops this read whether or not it was sent.
    return () => {
      live = false
      clearTimeout(timer)
    }
    // `inputAtomic` and `recipient` are folded into `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [service, kind, key, debounceMs])

  if (key === null) return { quote: null, pending: false }
  if (landed?.key !== key) return { quote: null, pending: true }
  return { quote: landed.quote, pending: false, error: landed.error }
}
