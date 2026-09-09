import { useEffect, useState } from "react"
import {
  DEFAULT_DECIMALS,
  Network,
  SWAP_ON_WITHDRAW_RELAYER_TIP,
  WITHDRAW_PROCESSOR_TIP,
} from "@obsidion/core/constants"
import {
  readFpcFundingCut,
  sandboxSwapOnWithdrawQuote,
  swapInputAmount,
  SwapOnWithdrawQuoteReader,
  type SwapOnWithdrawOutput,
  type SwapOnWithdrawQuote,
} from "@obsidion/sdk"
import { formatUnits, parseUnits, type Address, type PublicClient } from "viem"
import { getConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { tokenAmount } from "../../ui/format"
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

// An immutable on a per-deployment portal, so read it once.
let fpcFundingCutCache: { portal: Address; value: Promise<bigint> } | undefined

function fpcFundingCut(client: PublicClient, portal: Address): Promise<bigint> {
  if (fpcFundingCutCache?.portal !== portal) {
    const value = readFpcFundingCut(client, portal)
    fpcFundingCutCache = { portal, value }
    value.catch(() => {
      if (fpcFundingCutCache?.value === value) fpcFundingCutCache = undefined
    })
  }
  return fpcFundingCutCache.value
}

async function requestWithdrawalQuote(
  output: SwapOnWithdrawOutput,
  amountInAtomic: bigint,
): Promise<SwapOnWithdrawQuote> {
  const config = getConfig()
  const tuple = await getOxideTuple(config)
  const client = l1PublicClient(config)
  // Quote what the escrow will actually swap, not the typed amount: the portal pays the tips and
  // the FPC cut out of the burn, then the escrow holds back its relayer tip.
  const swapInput = swapInputAmount(amountInAtomic, {
    processorTip: WITHDRAW_PROCESSOR_TIP,
    proverTip: 0n,
    fpcFundingCut: await fpcFundingCut(client, requireTupleField(tuple, "portal") as Address),
    relayerTip: SWAP_ON_WITHDRAW_RELAYER_TIP,
  })
  if (swapInput <= 0n) throw new RangeError("Amount does not cover the withdrawal fees")
  // Sandbox quotes come from the mock router's own rate, so the estimate matches the executed
  // swap exactly; mainnet quotes come from Uniswap's QuoterV2.
  if (config.network === Network.SANDBOX) {
    return sandboxSwapOnWithdrawQuote(
      client,
      requireTupleField(tuple, "swapEscrowFactory") as Address,
      output,
      swapInput,
    )
  }
  return new SwapOnWithdrawQuoteReader(client, config.network).quoteExactInput(output, swapInput)
}

/**
 * The atomic floor a swap withdrawal has to clear: the processor tip plus everything the escrow's
 * own deductions take, so `planSwapOnWithdraw` has something left to swap. Zero for a direct DAI
 * withdrawal, and zero until the manifest answers — the form then only applies its own minimum, and
 * a too-small swap would still be caught at plan time.
 */
export function useSwapMinimumAtomic(receiveAsset: WithdrawalReceiveAsset): bigint {
  const [floor, setFloor] = useState(0n)

  useEffect(() => {
    if (receiveAsset === "DAI") {
      setFloor(0n)
      return
    }
    let active = true
    void (async () => {
      try {
        const config = getConfig()
        const tuple = await getOxideTuple(config)
        const cut = await fpcFundingCut(
          l1PublicClient(config),
          requireTupleField(tuple, "portal") as Address,
        )
        if (active) setFloor(WITHDRAW_PROCESSOR_TIP + cut + SWAP_ON_WITHDRAW_RELAYER_TIP)
      } catch {
        if (active) setFloor(0n)
      }
    })()
    return () => {
      active = false
    }
  }, [receiveAsset])

  return floor
}

/** The processor tip as a decimal display string — the whole fee a direct DAI withdrawal pays. */
export const WITHDRAW_TIP_DISPLAY = formatUnits(WITHDRAW_PROCESSOR_TIP, DEFAULT_DECIMALS)

/**
 * The all-in fee for a route, as a decimal display string in the burned asset. A direct DAI
 * withdrawal pays the processor tip alone; a swap route's fee is the whole floor above — processor
 * tip, FPC cut and relayer tip all come off the burn before the escrow has anything to swap.
 * Undefined while that floor is still unknown, which is not a figure to round down to the tip.
 */
export function withdrawalFeeDisplay(
  receiveAsset: WithdrawalReceiveAsset,
  swapMinimumAtomic: bigint,
): string | undefined {
  if (withdrawalReceiveAsset(receiveAsset).direct) return WITHDRAW_TIP_DISPLAY
  return swapMinimumAtomic > 0n ? formatUnits(swapMinimumAtomic, DEFAULT_DECIMALS) : undefined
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
        return `${tokenAmount(formatUnits(state.amountOut, state.decimals))} ${option.symbol}`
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
          Already net of withdrawal and swap fees. Estimate uses current pool state; the final
          amount can change before L1 execution.
        </small>
      )}
    </div>
  )
}
