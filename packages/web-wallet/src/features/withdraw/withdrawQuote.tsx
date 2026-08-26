import { useEffect, useState } from "react"
import { Network } from "@obsidion/core/constants"
import {
  sandboxSwapOnWithdrawQuote,
  SwapOnWithdrawQuoteReader,
  type SwapOnWithdrawOutput,
  type SwapOnWithdrawQuote,
} from "@obsidion/sdk"
import { formatUnits, parseUnits, type Address } from "viem"
import { getConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { withdrawalReceiveAsset, type WithdrawalReceiveAsset } from "./withdrawAssets"

export type WithdrawalQuoteState =
  | { status: "idle" }
  | { status: "loading" }
  | ({ status: "ready" } & SwapOnWithdrawQuote)
  | { status: "unavailable" }

export type RequestWithdrawalQuote = (
  output: SwapOnWithdrawOutput,
  amountInAtomic: bigint,
) => Promise<SwapOnWithdrawQuote>

async function requestWithdrawalQuote(
  output: SwapOnWithdrawOutput,
  amountInAtomic: bigint,
): Promise<SwapOnWithdrawQuote> {
  const config = getConfig()
  // Sandbox quotes come from the mock router's own rate, so the estimate matches the executed
  // swap exactly; mainnet quotes come from Uniswap's QuoterV2.
  if (config.network === Network.SANDBOX) {
    const tuple = await getOxideTuple(config)
    return sandboxSwapOnWithdrawQuote(
      l1PublicClient(config),
      requireTupleField(tuple, "swapEscrowFactory") as Address,
      output,
      amountInAtomic,
    )
  }
  return new SwapOnWithdrawQuoteReader(l1PublicClient(config), config.network).quoteExactInput(
    output,
    amountInAtomic,
  )
}

/** Debounced, stale-safe quote state for one exact source-asset amount. */
export function useWithdrawalQuote({
  receiveAsset,
  amountDisplay,
  amountInDecimals,
  enabled,
  network,
  requestQuote = requestWithdrawalQuote,
  debounceMs = 300,
}: {
  receiveAsset: WithdrawalReceiveAsset
  amountDisplay: string
  amountInDecimals: number
  enabled: boolean
  network: Network
  requestQuote?: RequestWithdrawalQuote
  debounceMs?: number
}): WithdrawalQuoteState {
  const [state, setState] = useState<WithdrawalQuoteState>({ status: "idle" })

  useEffect(() => {
    let amountInAtomic: bigint
    try {
      amountInAtomic = parseUnits(amountDisplay.trim(), amountInDecimals)
    } catch {
      setState({ status: "idle" })
      return
    }
    if (!enabled || amountInAtomic <= 0n) {
      setState({ status: "idle" })
      return
    }
    if (receiveAsset === "DAI") {
      setState({ status: "ready", amountOut: amountInAtomic, decimals: 18 })
      return
    }
    // Testnet has no swap stack; sandbox and mainnet both have a quote source.
    if (network !== Network.MAINNET && network !== Network.SANDBOX) {
      setState({ status: "unavailable" })
      return
    }

    let active = true
    setState({ status: "loading" })
    const timer = window.setTimeout(() => {
      void requestQuote(receiveAsset, amountInAtomic).then(
        (quote) => {
          if (active) setState({ status: "ready", ...quote })
        },
        () => {
          if (active) setState({ status: "unavailable" })
        },
      )
    }, debounceMs)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [amountDisplay, amountInDecimals, debounceMs, enabled, network, receiveAsset, requestQuote])

  return state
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
      case "idle":
        return "—"
      case "loading":
        return "Loading…"
      case "unavailable":
        return "Estimate unavailable"
      case "ready":
        return `${formatUnits(state.amountOut, state.decimals)} ${option.symbol}`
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
        <span>Estimated received:</span>
        <b>{value}</b>
      </div>
      {!option.direct && (
        <small>
          Estimate uses current pool state. Final amount can change before L1 execution.
        </small>
      )}
    </div>
  )
}
