import { useEffect, useRef, useState } from "react"
import { DEFAULT_DECIMALS, Network, WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  readFpcFundingCut,
  SwapOnWithdrawSimulator,
  SwapTipExceedsInputError,
  type SwapOnWithdrawOutput,
} from "@obsidion/sdk"
import { formatUnits, type Address, type PublicClient } from "viem"
import { getConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { tokenAmount } from "../../ui/format"
import { withdrawalReceiveAsset, type WithdrawalReceiveAsset } from "./withdrawAssets"

/** The DAI a swap route takes off the burn ahead of the swap, known once a simulation priced it. */
export interface SwapFee {
  /** DAI the escrow commits to paying whoever runs the swap: 1.5x the relayer's simulated break-even. */
  relayerTip: bigint
  /** `OxidePortal.FPC_FUNDING_CUT`. */
  fpcFundingCut: bigint
  /** Processor tip + FPC cut + relayer tip: the atomic floor an amount has to clear to leave a swap. */
  floorAtomic: bigint
}

export interface SwapEstimate {
  /** Exact output in the selected asset's smallest unit. */
  amountOut: bigint
  /** Decimal exponent for formatting `amountOut`. */
  decimals: number
}

export interface WithdrawalQuoteState {
  status: "idle" | "loading" | "ready" | "unavailable"
  /** The route's fee. Kept through a reload, so the floor never flickers away; never set on the direct route. */
  fee?: SwapFee
  /** The output for the exact amount. Absent while only the fee is priced, and for an amount below the floor. */
  estimate?: SwapEstimate
}

/** One simulation's answer: the fee always, the output only for a real amount above the floor. */
export interface SwapQuote {
  fee: SwapFee
  estimate?: SwapEstimate
}

export type SimulateSwap = (args: {
  output: SwapOnWithdrawOutput
  /** Absent prices the route alone, on a reference amount. */
  amountAtomic?: bigint
  /** Absent prices against a placeholder recipient. */
  recipient?: Address
  /** The tip the previous simulation produced, so the gas estimate runs with it committed. */
  previousTip?: bigint
}) => Promise<SwapQuote>

/** How often a priced route is re-simulated: the relayer's own re-quote cadence. */
export const SWAP_QUOTE_REFRESH_MS = 30_000

/** Priced when there is no amount yet. Gas does not depend on the swap size, so any fillable amount serves. */
const REFERENCE_AMOUNT = 1_000n * 10n ** 18n
/** Priced when there is no recipient yet: an address that accepts ETH and holds no code. */
const REFERENCE_RECIPIENT = "0x000000000000000000000000000000000000dEaD" as Address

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

// Caches the deployment reads (escrow implementation, feed, balance slot) across simulations.
let simulatorCache: { key: string; simulator: SwapOnWithdrawSimulator } | undefined

function swapSimulator(client: PublicClient, tuple: OxideEnvTuple): SwapOnWithdrawSimulator {
  const addresses = {
    swapEscrowFactory: requireTupleField(tuple, "swapEscrowFactory") as Address,
    operationExecutor: requireTupleField(tuple, "operationExecutor") as Address,
    token: requireTupleField(tuple, "token") as Address,
  }
  const key = Object.values(addresses).join("|")
  if (simulatorCache?.key !== key) {
    simulatorCache = { key, simulator: new SwapOnWithdrawSimulator(client, addresses) }
  }
  return simulatorCache.simulator
}

/**
 * Simulate the swap oxide's relayer will run for this withdrawal and price its tip off that. The fee
 * is always answered: an amount the fee leaves nothing of gets its floor back without an estimate, and
 * no amount at all prices the route on a reference amount.
 */
const simulateSwap: SimulateSwap = async (args) => {
  const config = getConfig()
  const tuple = await getOxideTuple(config)
  const client = l1PublicClient(config)
  const cut = await fpcFundingCut(client, requireTupleField(tuple, "portal") as Address)
  const simulator = swapSimulator(client, tuple)
  const fee = (relayerTip: bigint): SwapFee => ({
    relayerTip,
    fpcFundingCut: cut,
    floorAtomic: WITHDRAW_PROCESSOR_TIP + cut + relayerTip,
  })
  // An amount the portal's own deductions consume cannot be simulated; price the route instead.
  const exact =
    args.amountAtomic !== undefined && args.amountAtomic > WITHDRAW_PROCESSOR_TIP + cut
      ? args.amountAtomic
      : undefined
  try {
    const simulation = await simulator.simulate({
      output: args.output,
      amount: exact ?? REFERENCE_AMOUNT,
      deductions: { processorTip: WITHDRAW_PROCESSOR_TIP, proverTip: 0n, fpcFundingCut: cut },
      recipient: args.recipient ?? REFERENCE_RECIPIENT,
      previousTip: args.previousTip,
    })
    return {
      fee: fee(simulation.relayerTip),
      estimate:
        exact === undefined
          ? undefined
          : { amountOut: simulation.amountOut, decimals: simulation.decimals },
    }
  } catch (err) {
    if (err instanceof SwapTipExceedsInputError) return { fee: fee(err.tip.relayerTip) }
    throw err
  }
}

/**
 * Live pricing for one receive asset: the route's fee and, for an amount, its output estimate. Runs the
 * simulator on the debounced amount, re-runs it every {@link SWAP_QUOTE_REFRESH_MS} while a swap route is
 * selected, and feeds each tip back into the next run. A simulation that fails leaves the route
 * unavailable — there is no fallback tip to offer the relayer.
 */
export function useSwapSimulation({
  receiveAsset,
  amountAtomic,
  recipient,
  network,
  simulate = simulateSwap,
  debounceMs = 300,
  refreshMs = SWAP_QUOTE_REFRESH_MS,
}: {
  receiveAsset: WithdrawalReceiveAsset
  /** The burn amount. Absent (or non-positive) prices the route alone. */
  amountAtomic?: bigint
  recipient?: Address
  network: Network
  simulate?: SimulateSwap
  debounceMs?: number
  refreshMs?: number
}): WithdrawalQuoteState {
  const requestKey = JSON.stringify([receiveAsset, amountAtomic?.toString(), recipient, network])
  const [snapshot, setSnapshot] = useState<{ key: string; state: WithdrawalQuoteState }>({
    key: requestKey,
    state: { status: "idle" },
  })
  const lastTip = useRef<bigint | undefined>(undefined)

  useEffect(() => {
    const setState = (state: WithdrawalQuoteState) => setSnapshot({ key: requestKey, state })
    const amount = amountAtomic !== undefined && amountAtomic > 0n ? amountAtomic : undefined
    if (receiveAsset === "DAI") {
      setState(
        amount === undefined
          ? { status: "idle" }
          : { status: "ready", estimate: { amountOut: amount, decimals: DEFAULT_DECIMALS } },
      )
      return
    }
    // Testnet has no swap stack; sandbox and mainnet both deploy one.
    if (network !== Network.MAINNET && network !== Network.SANDBOX) {
      setState({ status: "unavailable" })
      return
    }

    let active = true
    let inFlight = false
    setSnapshot((current) => ({
      key: requestKey,
      state: { status: "loading", fee: current.state.fee },
    }))
    const run = async () => {
      if (inFlight) return
      inFlight = true
      try {
        const quote = await simulate({
          output: receiveAsset,
          amountAtomic: amount,
          recipient,
          previousTip: lastTip.current,
        })
        if (!active) return
        lastTip.current = quote.fee.relayerTip
        setState({ status: "ready", ...quote })
      } catch {
        if (active) setState({ status: "unavailable" })
      } finally {
        inFlight = false
      }
    }
    const timer = window.setTimeout(() => void run(), debounceMs)
    const interval = window.setInterval(() => void run(), refreshMs)
    return () => {
      active = false
      window.clearTimeout(timer)
      window.clearInterval(interval)
    }
  }, [amountAtomic, debounceMs, network, receiveAsset, recipient, refreshMs, simulate, requestKey])

  // Effects in consumers run before this hook's state reset is rendered. Never expose a ready
  // quote from the previous inputs during that render, even if its simulation already finished.
  return snapshot.key === requestKey
    ? snapshot.state
    : { status: "loading", fee: snapshot.state.fee }
}

/**
 * The atomic floor a swap withdrawal has to clear: the processor tip plus everything the escrow's
 * own deductions take, so `planSwapOnWithdraw` has something left to swap. Zero for a direct DAI
 * withdrawal, and zero until a simulation answers — the form then only applies its own minimum, and
 * a too-small swap would still be caught at plan time.
 */
export function swapFloorAtomic(state: WithdrawalQuoteState): bigint {
  return state.fee?.floorAtomic ?? 0n
}

/** The processor tip as a decimal display string — the whole fee a direct DAI withdrawal pays. */
export const WITHDRAW_TIP_DISPLAY = formatUnits(WITHDRAW_PROCESSOR_TIP, DEFAULT_DECIMALS)

/**
 * The all-in fee for a route, as a decimal display string in the burned asset. A direct DAI
 * withdrawal pays the processor tip alone; a swap route's fee is the whole floor — processor tip,
 * FPC cut and relayer tip all come off the burn before the escrow has anything to swap. Undefined
 * while that floor is still unknown, which is not a figure to round down to the tip.
 */
export function withdrawalFeeDisplay(
  receiveAsset: WithdrawalReceiveAsset,
  state: WithdrawalQuoteState,
): string | undefined {
  if (withdrawalReceiveAsset(receiveAsset).direct) return WITHDRAW_TIP_DISPLAY
  return state.fee ? formatUnits(state.fee.floorAtomic, DEFAULT_DECIMALS) : undefined
}

/** True when the relayer tip would eat more than a fifth of the amount. */
export function swapTipIsHigh(state: WithdrawalQuoteState, amountAtomic?: bigint): boolean {
  return (
    state.fee !== undefined &&
    amountAtomic !== undefined &&
    amountAtomic > 0n &&
    state.fee.relayerTip * 5n > amountAtomic
  )
}

export const SWAP_UNAVAILABLE_COPY = "Swap fee unavailable, withdraw DAI instead."

/** What the swap fee is made of, and why the route is closed when it cannot be priced. */
export function SwapFeeNote({
  state,
  amountAtomic,
}: {
  state: WithdrawalQuoteState
  amountAtomic?: bigint
}) {
  if (state.status === "unavailable") {
    return (
      <p className="ww-withdraw__warning" role="status">
        {SWAP_UNAVAILABLE_COPY}
      </p>
    )
  }
  if (!state.fee) return null
  const tip = formatUnits(state.fee.relayerTip, DEFAULT_DECIMALS)
  return (
    <>
      <small className="ww-withdraw__fee-note">
        Includes {tokenAmount(tip)} DAI relayer tip for L1 gas.
      </small>
      {swapTipIsHigh(state, amountAtomic) && (
        <p className="ww-withdraw__warning" role="status">
          The relayer tip is over 20% of this amount. The tip is the same for any amount, so a
          larger withdrawal loses less of it; a DAI withdrawal pays no tip.
        </p>
      )}
    </>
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
      case "idle":
        return "—"
      case "loading":
        return "Loading…"
      case "unavailable":
        return "Estimate unavailable"
      case "ready":
        return state.estimate
          ? `${tokenAmount(formatUnits(state.estimate.amountOut, state.estimate.decimals))} ${
              option.symbol
            }`
          : "—"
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
