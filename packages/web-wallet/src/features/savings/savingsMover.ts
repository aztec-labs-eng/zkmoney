/**
 * What the move sheet moves into or out of: the holdings it can pick from, and the quote and
 * move of the one picked, through the moves engine.
 */
import { useCallback } from "react"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { WalletError, useResource, useStore } from "@obsidion/front-core"
import type { SavingsDirection, SavingsQuote } from "@obsidion/front-core"
import { moveQuoteFigures, sharesUsd } from "@obsidion/front-core/holdings"
import type { HoldingValue } from "@obsidion/front-core/holdings"
import type { HoldingKind } from "@obsidion/core/oxide"
import type { Address } from "viem"
import { useSession } from "../../session/session"
import { usdAtomic } from "../../ui/format"

/** The review's figures; every one but `amount` in USD base units. */
export type MoveQuote = Pick<SavingsQuote, "direction" | "amount" | "value" | "net" | "fee">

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
  /** The portal a move out of the picked holding burns on, for its amount cap. */
  portal?: string
  quote(direction: SavingsDirection, amount: bigint): Promise<MoveQuote>
  /** A move in that lands `amount` in Savings, its tips on top. */
  quoteOnTop(amount: bigint): Promise<MoveQuote>
  move(direction: SavingsDirection, amount: bigint): Promise<void>
  /** The picked holding's token is the wrapped native token, which can leave to L1 as ETH. */
  native: boolean
  /**
   * A move out of `amount` paid to `recipient` on L1 as ETH. Throws `move.tipsExceedAmount`, its
   * `data.fee` the tip in USD, when the tip takes the whole amount.
   */
  quoteToL1(amount: bigint, recipient: Address): Promise<MoveQuote>
  moveToL1(amount: bigint, recipient: Address): Promise<void>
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
  const holding = listed.find((p) => p.featureId === selected)
  const figure = holding?.figure
  const engineQuote = useCallback(
    async (direction: SavingsDirection, amount: bigint, tipsOnTop = false): Promise<MoveQuote> => {
      if (!service || !selected || !figure) throw new WalletError("wallet.notReady")
      const quote = await service.quote(selected, direction, amount, { tipsOnTop })
      return moveQuoteFigures(quote, figure, DEFAULT_DECIMALS)
    },
    [service, selected, figure],
  )
  const quoteOnTop = useCallback((amount: bigint) => engineQuote("in", amount, true), [engineQuote])
  const quoteToL1 = useCallback(
    async (amount: bigint, recipient: Address): Promise<MoveQuote> => {
      if (!service || !selected || !figure) throw new WalletError("wallet.notReady")
      const order = { amount, recipient, native: true }
      const { relayerTip: tip } = await service.quoteSend(selected, order).catch((err: unknown) => {
        if (!(err instanceof WalletError && err.code === "move.tipsExceedAmount")) throw err
        const fee = usdAtomic(sharesUsd(BigInt(err.data?.tips ?? 0), figure))
        throw new WalletError(err.code, err.detail, { cause: err, data: { fee } })
      })
      const value = sharesUsd(amount, figure)
      const net = sharesUsd(amount - tip, figure)
      return { direction: "out", amount, value, net, fee: value - net }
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
    ...(portal ? { portal } : {}),
    quote: engineQuote,
    quoteOnTop,
    async move(direction, amount) {
      if (!service || !selected) throw new WalletError("wallet.notReady")
      await (direction === "in"
        ? service.add(selected, amount)
        : service.withdraw(selected, amount))
    },
    native: !!figure?.native,
    quoteToL1,
    async moveToL1(amount, recipient) {
      if (!service || !selected) throw new WalletError("wallet.notReady")
      await service.send(selected, { amount, recipient, native: true })
    },
  }
}
