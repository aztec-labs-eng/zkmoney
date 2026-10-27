import { useEffect, useState, useSyncExternalStore } from "react"
import { parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  SAVINGS_SUGGESTION_SNOOZE_MS,
  SavingsFeeError,
  SavingsIdleWatchStorage,
  idleSavingsAmount,
  observeMainBalance,
  quoteSavingsRoundTrip,
  useConfigValue,
  useSavings,
  type SavingsIdleWatch,
  type SavingsRoundTrip,
} from "@obsidion/front-core"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { amountError, usdAtomic } from "../../ui/format"
import { FEE_UNAVAILABLE_COPY } from "../withdraw/withdrawQuote"

const QUOTE_DEBOUNCE_MS = 400

/** The buffer text in DAI base units; undefined while it is not a valid amount. */
export function bufferAtomic(text: string): bigint | undefined {
  return text && !amountError(text) ? parseUnits(text, DEFAULT_DECIMALS) : undefined
}

/** The opt-in and the buffer Main keeps, both per wallet. Suggestions start off. */
export function useSavingsSuggestionSettings() {
  const enabled = useConfigValue("savingsSuggestions")
  const buffer = useConfigValue("savingsBuffer")
  return {
    enabled: enabled.value,
    setEnabled: enabled.setValue,
    buffer: buffer.value,
    setBuffer: buffer.setValue,
  }
}

// One watch per page, so Home and the opt-in sheet see the same one.
let store: SavingsIdleWatchStorage | undefined
let watch: SavingsIdleWatch | undefined
let loading: Promise<void> | undefined
const listeners = new Set<() => void>()

function loadWatch(): void {
  store ??= new SavingsIdleWatchStorage(webStorage)
  loading ??= store.load().then(
    (loaded) => {
      watch ??= loaded
      for (const listener of [...listeners]) listener()
    },
    (err: unknown) => console.warn("[savings] the idle watch could not be read:", err),
  )
}

function writeWatch(next: SavingsIdleWatch): void {
  watch = next
  for (const listener of [...listeners]) listener()
  store ??= new SavingsIdleWatchStorage(webStorage)
  void store.save(next).catch((err: unknown) => {
    console.warn("[savings] the idle watch could not be saved:", err)
  })
}

/** Starts the watch again: the opt-in counts Main's time above the buffer from now on. */
export const restartIdleWatch = () => writeWatch({})

export function __resetIdleWatchForTests(): void {
  store = undefined
  watch = undefined
  loading = undefined
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  loadWatch()
  return () => listeners.delete(listener)
}

/**
 * While suggestions are on, records Main's settled balance against the buffer and returns what has
 * stayed above it for the whole dwell. `main` is undefined while the balance is not known.
 */
export function useIdleSavings(main: bigint | undefined): {
  idle: bigint | undefined
  snooze: () => void
} {
  const { enabled, buffer } = useSavingsSuggestionSettings()
  const bufferValue = bufferAtomic(buffer)
  const current = useSyncExternalStore(subscribe, () => watch)
  useEffect(() => {
    if (!enabled || current === undefined || main === undefined || bufferValue === undefined) return
    const next = observeMainBalance(current, main, bufferValue, Date.now())
    if (next !== current) writeWatch(next)
  }, [enabled, current, main, bufferValue])
  const idle =
    enabled && current && bufferValue !== undefined
      ? idleSavingsAmount(current, bufferValue, Date.now())
      : undefined
  const snooze = () =>
    writeWatch({ ...(watch ?? {}), snoozedUntil: Date.now() + SAVINGS_SUGGESTION_SNOOZE_MS })
  return { idle, snooze }
}

export interface RoundTripState {
  trip?: SavingsRoundTrip
  error?: string
  quoting: boolean
}

/** The moves in and back out of `amount`, priced now; nothing without an amount or a position. */
export function useSavingsRoundTrip(amount: bigint | undefined): RoundTripState {
  const { position, quote } = useSavings()
  const sharePrice = position?.sharePrice
  const apy = position?.apy
  const [state, setState] = useState<RoundTripState>({ quoting: false })
  useEffect(() => {
    if (amount === undefined || amount <= 0n || !sharePrice) {
      setState({ quoting: false })
      return
    }
    let stale = false
    setState({ quoting: true })
    const timer = setTimeout(() => {
      quoteSavingsRoundTrip(quote, amount, sharePrice, apy).then(
        (trip) => !stale && setState({ trip, quoting: false }),
        (err: unknown) =>
          !stale &&
          setState({
            quoting: false,
            error:
              err instanceof SavingsFeeError
                ? `The amount does not cover the fees (${usdAtomic(err.fee)}).`
                : FEE_UNAVAILABLE_COPY,
          }),
      )
    }, QUOTE_DEBOUNCE_MS)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [amount, sharePrice, apy, quote])
  return state
}
