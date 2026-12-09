import { useMemo } from "react"
import {
  UNREAD,
  type QueryState,
  type ReadonlyStore,
  directQuote,
  type ExecutorTerms,
  type SwapQuote,
  type WithdrawalQuoteState,
  ACTIVE_SOURCE,
  feeOf,
  priced,
  sameRoute,
  shownQuote,
  SWAP_DEBOUNCE_MS,
  swapsTo,
  type RouteKey,
  type SwapKey,
} from "@obsidion/front-core"
import { useDebouncedKey, useStore } from "@obsidion/front-core/react"
import { DEFAULT_DECIMALS, Network } from "@obsidion/core/constants"
import { formatUnits, type Address } from "viem"
import { useSession } from "../../session/session"
import { shortL1Addr, tokenAmount, usdFigure } from "../parts/format"
import {
  withdrawalReceiveAsset,
  type WithdrawalReceiveAsset,
} from "@obsidion/wallet-features/withdraw/withdrawAssets"
import { fmtNodes } from "../../lib/fmt"
import copy from "@obsidion/wallet-features/withdraw/withdrawQuote.copy"

/**
 * Live pricing for one receive asset: the route's fee and, for an amount, its output estimate. The
 * direct route's fee is the executor's fee and the fixed tips, so it reads only the executor's fee.
 * A swap route, and DAI with a gas share, reads the page's simulation of the inputs the user has held
 * for {@link SWAP_DEBOUNCE_MS}, re-run every `SWAP_QUOTE_REFRESH_MS` while shown.
 */
export function useSwapSimulation({
  receiveAsset,
  amountAtomic,
  recipient,
  network,
  sourceKey = ACTIVE_SOURCE,
  executor,
  proverTip = 0n,
  daiForGas = 0n,
  relayed = false,
  quotes,
}: {
  receiveAsset: WithdrawalReceiveAsset
  /** The burn amount. Absent (or non-positive) prices the route alone. */
  amountAtomic?: bigint
  recipient?: Address
  network: Network
  /** The deployment a swap prices on, null while it is unread: a fee never carries to another. */
  sourceKey?: string | null
  /** The source executor's fee and beneficiary: the active one's when absent, none when null. */
  executor?: ReadonlyStore<QueryState<ExecutorTerms>> | null
  /** Offered on the burn; every route's fee includes it. */
  proverTip?: bigint
  /** DAI the executor swaps to ETH for the recipient; even DAI is then a swapped payout. */
  daiForGas?: bigint
  /** The deployment's relay releases the burn, which then carries no relayer tip and no prover tip. */
  relayed?: boolean
  /** Where a swap key's quote is read: the page's when absent. */
  quotes?: (key: SwapKey) => ReadonlyStore<QueryState<SwapQuote>>
}): WithdrawalQuoteState {
  const { page } = useSession()
  const feeRead = useStore(executor === undefined ? page.activeExecutorTerms : executor ?? UNREAD)
  const amount = amountAtomic !== undefined && amountAtomic > 0n ? amountAtomic : undefined
  const typed = useMemo(
    (): RouteKey => ({
      source: sourceKey,
      output: receiveAsset,
      amountAtomic: amount,
      recipient,
      proverTip,
      daiForGas,
      relayed,
    }),
    [sourceKey, receiveAsset, amount, recipient, proverTip, daiForGas, relayed],
  )
  const { key, before } = useDebouncedKey(typed, SWAP_DEBOUNCE_MS)
  // Testnet has no swap stack; sandbox and mainnet both deploy one.
  const swappable = network === Network.MAINNET || network === Network.SANDBOX
  const quoted = (k: RouteKey | undefined) =>
    swappable && k && priced(k) && swapsTo(k) ? (quotes ?? page.swapQuote)(k) : UNREAD
  const read = useStore(quoted(key))
  // The key held before carries its fee, read only until the held key has one of its own.
  const carry = before && sameRoute(before, typed) && !feeOf(read) ? before : undefined
  const earlier = useStore(quoted(carry))

  if (!swapsTo(typed))
    return directQuote(executor === null ? null : feeRead, proverTip, amount, relayed)
  if (!swappable || !priced(typed)) return { status: "unavailable" }
  return shownQuote(typed, { key, state: read }, carry && { key: carry, state: earlier })
}

/** The executor's protocol fee inside a quoted fee, and who receives it; nothing when it takes none. */
export function ProtocolFeeNote({ fee, beneficiary }: { fee?: bigint; beneficiary?: Address }) {
  if (!fee) return null
  const shown = usdFigure(formatUnits(fee, DEFAULT_DECIMALS))
  return (
    <small className="ww-withdraw__fee-note">
      {beneficiary
        ? fmtNodes(copy.protocolFeeTo, {
            fee: shown,
            beneficiary: <span title={beneficiary}>{shortL1Addr(beneficiary)}</span>,
          })
        : fmtNodes(copy.protocolFee, { fee: shown })}
    </small>
  )
}

export function WithdrawalEstimate({
  receiveAsset,
  state,
}: {
  receiveAsset: WithdrawalReceiveAsset
  state: WithdrawalQuoteState
}) {
  const option = withdrawalReceiveAsset(receiveAsset)
  const value = (() => {
    switch (state.status) {
      case "loading":
        return copy.loading
      case "unavailable":
        return copy.unavailable
      case "ready":
        return state.estimate
          ? `${tokenAmount(formatUnits(state.estimate.amountOut, state.estimate.decimals))} ${
              option.symbol
            }`
          : copy.none
    }
  })()

  return (
    <div
      className="ww-withdraw__estimate"
      data-quote-state={state.status}
      aria-live="polite"
      aria-busy={state.status === "loading"}
    >
      <div>
        <span>{copy.estimated}</span>
        <b>{value}</b>
      </div>
      {!option.direct && <small>{copy.netOfFees}</small>}
    </div>
  )
}
