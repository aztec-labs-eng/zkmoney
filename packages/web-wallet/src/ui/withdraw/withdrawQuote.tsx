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

export function useSwapSimulation({
  receiveAsset,
  amountAtomic,
  recipient,
  network,
  sourceKey = ACTIVE_SOURCE,
  executor,
  proverTip = 0n,
  daiForGas = 0n,
  quotes,
}: {
  receiveAsset: WithdrawalReceiveAsset
  amountAtomic?: bigint
  recipient?: Address
  network: Network
  sourceKey?: string | null
  executor?: ReadonlyStore<QueryState<ExecutorTerms>> | null
  proverTip?: bigint
  daiForGas?: bigint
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
    }),
    [sourceKey, receiveAsset, amount, recipient, proverTip, daiForGas],
  )
  const { key, before } = useDebouncedKey(typed, SWAP_DEBOUNCE_MS)
  const swappable = network === Network.MAINNET || network === Network.SANDBOX
  const quoted = (k: RouteKey | undefined) =>
    swappable && k && priced(k) && swapsTo(k) ? (quotes ?? page.swapQuote)(k) : UNREAD
  const read = useStore(quoted(key))
  const carry = before && sameRoute(before, typed) && !feeOf(read) ? before : undefined
  const earlier = useStore(quoted(carry))

  if (!swapsTo(typed)) return directQuote(executor === null ? null : feeRead, proverTip, amount)
  if (!swappable || !priced(typed)) return { status: "unavailable" }
  return shownQuote(typed, { key, state: read }, carry && { key: carry, state: earlier })
}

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
