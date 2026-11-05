/**
 * What the move sheet moves into or out of: the holdings it can pick from, and the quote and
 * move of the one picked, through the moves engine.
 */
import { useCallback, useMemo } from "react"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { SavingsFeeError, WalletError, useResource, useStore } from "@obsidion/front-core"
import type { SavingsDirection, SavingsMoveStage, SavingsQuote } from "@obsidion/front-core"
import { moveQuoteFigures, sharesUsd } from "@obsidion/front-core/holdings"
import type { HoldingValue } from "@obsidion/front-core/holdings"
import type { HoldingKind } from "@obsidion/core/oxide"
import { TipExceedsAmountError } from "@obsidion/sdk"
import type { Address } from "viem"
import { useSession } from "../../session/session"

/** The review's figures; every one but `amount` in USD base units. */
export type MoveQuote = Pick<
  SavingsQuote,
  "direction" | "amount" | "value" | "net" | "fee" | "withdrawalFee" | "feeBeneficiary"
>

export interface MoveTarget {
  featureId: string
  /** The profile's name; absent on a held holding it does not list. */
  name?: string
  /** Takes moves out only. */
  exitOnly: boolean
}

export interface SavingsMover {
  /** Every holding a move in `direction` can pick, in the profile's order. */
  targets: MoveTarget[]
  selected?: string
  /** The picked holding's risks, from its profile entry. */
  riskText?: string
  /** What the picked one holds: its shares, and their worth in USD base units. */
  position: { shares: bigint; value: bigint; apy?: number } | null
  /** The bridge a move out of the picked holding burns on, for its amount cap. */
  deployment: () => Promise<Pick<OxideEnvTuple, "portal"> | undefined>
  quote(direction: SavingsDirection, amount: bigint): Promise<MoveQuote>
  /** A move in that lands `amount` in Savings, its tips on top. */
  quoteOnTop(amount: bigint): Promise<MoveQuote>
  move(
    direction: SavingsDirection,
    amount: bigint,
    onStage: (stage: SavingsMoveStage) => void,
  ): Promise<void>
  /** The picked holding's token is the wrapped native token, which can leave to L1 as ETH. */
  native: boolean
  /** A move out of `amount` paid to `recipient` on L1 as ETH. */
  quoteToL1(amount: bigint, recipient: Address): Promise<MoveQuote>
  moveToL1(
    amount: bigint,
    recipient: Address,
    onStage: (stage: SavingsMoveStage) => void,
  ): Promise<void>
}

const held = (p: HoldingValue) => (p.shares ?? 0n) > 0n

/** The move sheet's holdings of `kind` for `direction`, and the one `picked`; the first by default. */
export function useSavingsMover(
  direction: SavingsDirection,
  picked: string | undefined,
  kind: HoldingKind = "yield",
): SavingsMover {
  const session = useSession()
  const yieldRegistry = useStore(session.holdings.yield)
  const spotRegistry = useStore(session.holdings.spot)
  const yieldValues = useStore(session.yieldValues)
  const spotValues = useStore(session.spotValues)
  const service = useResource(session.movesService)
  const escrow = useResource(session.escrow)
  // Until the service is built every listed holding shows; its quote waits for the service.
  const unready = new Set(
    service?.list().flatMap((p) => (p.availability === "ready" ? [] : [p.featureId])) ?? [],
  )
  const listed = kind === "spot" ? spotValues : yieldValues.holdings
  const targets = listed.filter((p) =>
    direction === "in" ? !p.exitOnly && !unready.has(p.featureId) : held(p),
  )
  const selected = targets.find((t) => t.featureId === picked)?.featureId ?? targets[0]?.featureId
  const registry = kind === "spot" ? spotRegistry : yieldRegistry
  const entry = registry?.holdings.find((p) => p.featureId === selected)
  const portal = entry?.held.portal
  const riskText = entry?.display?.riskText
  // The Sky escrow position moves out through its own source, never through the engine.
  const onEscrow = !!escrow && selected === escrow.featureId
  const capPortal = onEscrow ? escrow.savings.portal : portal
  const deployment = useMemo(
    () => async () => capPortal ? { portal: capPortal } : undefined,
    [capPortal],
  )
  const holding = listed.find((p) => p.featureId === selected)
  const figure = holding?.figure
  const engineQuote = useCallback(
    async (direction: SavingsDirection, amount: bigint, tipsOnTop = false): Promise<MoveQuote> => {
      if (onEscrow && direction === "out") return escrow.quoteOut(amount)
      if (!service || !selected || !figure) throw new WalletError("wallet.notReady")
      try {
        const quote = await service.quote(selected, direction, amount, { tipsOnTop })
        return { ...moveQuoteFigures(quote, figure, DEFAULT_DECIMALS), withdrawalFee: 0n }
      } catch (err) {
        if (err instanceof TipExceedsAmountError) throw new SavingsFeeError(err.tips)
        throw err
      }
    },
    [service, selected, figure, onEscrow, escrow],
  )
  const quoteOnTop = useCallback((amount: bigint) => engineQuote("in", amount, true), [engineQuote])
  const quoteToL1 = useCallback(
    async (amount: bigint, recipient: Address): Promise<MoveQuote> => {
      if (!service || !selected || !figure) throw new WalletError("wallet.notReady")
      const { relayerTip: tip } = await service.quoteSend(selected, {
        amount,
        recipient,
        native: true,
      })
      if (tip >= amount) throw new SavingsFeeError(sharesUsd(tip, figure))
      const value = sharesUsd(amount, figure)
      const net = sharesUsd(amount - tip, figure)
      return { direction: "out", amount, value, net, fee: value - net, withdrawalFee: 0n }
    },
    [service, selected, figure],
  )
  return {
    targets: targets.map(({ featureId, name, exitOnly }) => ({
      featureId,
      exitOnly,
      ...(name ? { name } : {}),
    })),
    selected,
    ...(riskText ? { riskText } : {}),
    position:
      holding?.shares !== undefined && holding.usd !== undefined
        ? {
            shares: holding.shares,
            value: holding.usd,
            ...(figure?.apy === undefined ? {} : { apy: figure.apy }),
          }
        : null,
    deployment,
    quote: engineQuote,
    quoteOnTop,
    async move(direction, amount, onStage) {
      if (onEscrow && direction === "out") return void (await escrow.moveOut(amount, onStage))
      if (!service || !selected) throw new WalletError("wallet.notReady")
      // The route is built and the burn signed inside one call: nothing is left to cancel.
      onStage("proving")
      await (direction === "in"
        ? service.add(selected, amount)
        : service.withdraw(selected, amount))
    },
    native: !!figure?.native,
    quoteToL1,
    async moveToL1(amount, recipient, onStage) {
      if (!service || !selected) throw new WalletError("wallet.notReady")
      onStage("proving")
      await service.send(selected, { amount, recipient, native: true })
    },
  }
}
