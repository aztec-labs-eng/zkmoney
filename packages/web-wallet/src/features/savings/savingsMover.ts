/**
 * What the move sheet moves into or out of: the positions it can pick from, and the quote and
 * move of the one picked. Vault positions go through the positions engine; Sky's escrow feature
 * through its source, until D7 retires it.
 */
import { useCallback, useMemo } from "react"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  SavingsFeeError,
  WalletError,
  useResource,
  useSavings,
  useStore,
} from "@obsidion/front-core"
import type { SavingsDirection, SavingsMoveStage, SavingsQuote } from "@obsidion/front-core"
import { positionQuoteFigures } from "@obsidion/front-core/positions"
import type { PositionHolding } from "@obsidion/front-core/positions"
import { VaultTipExceedsAmountError } from "@obsidion/sdk"
import { useSession } from "../../session/session"
import { getConfig } from "../../config/env"
import { getSavingsTuple } from "./savingsGateway"
import { onEngine } from "./savingsView"

/** The review's figures; every one but `amount` in USD base units. */
export type MoveQuote = Pick<
  SavingsQuote,
  "direction" | "amount" | "value" | "net" | "fee" | "withdrawalFee" | "feeBeneficiary"
>

export interface MoveTarget {
  featureId: string
  /** The profile's name; absent on a held position it does not list. */
  name?: string
  /** Takes moves out only. */
  exitOnly: boolean
}

export interface SavingsMover {
  /** Every position a move in `direction` can pick, in the profile's order. */
  targets: MoveTarget[]
  selected?: string
  /** The picked position's risks, from its profile entry; absent on Sky's escrow. */
  riskText?: string
  /** The picked one's holding: its shares, and their worth in USD base units. */
  position: { shares: bigint; value: bigint; apy?: number } | null
  /** The bridge a move out of the picked position burns on, for its amount cap. */
  deployment: () => Promise<Pick<OxideEnvTuple, "portal"> | undefined>
  quote(direction: SavingsDirection, amount: bigint): Promise<MoveQuote>
  /** A move in that lands `amount` in Savings, its tips on top; absent where the sheet must search. */
  quoteOnTop?(amount: bigint): Promise<MoveQuote>
  move(
    direction: SavingsDirection,
    amount: bigint,
    onStage: (stage: SavingsMoveStage) => void,
  ): Promise<void>
}

const escrowDeployment = () => getSavingsTuple(getConfig())

const held = (p: PositionHolding) => (p.shares ?? 0n) > 0n

/** The move sheet's positions for `direction`, and the one `picked`; the first by default. */
export function useSavingsMover(
  direction: SavingsDirection,
  picked: string | undefined,
): SavingsMover {
  const session = useSession()
  const escrow = useSavings()
  const engine = useStore(session.positions, onEngine)
  const registry = useStore(session.positions)
  const holdings = useStore(session.positionHoldings)
  const service = useResource(session.positionsService)
  // Until the service is built every listed position shows; its quote waits for the service.
  const unready = new Set(
    service?.list().flatMap((p) => (p.availability === "ready" ? [] : [p.featureId])) ?? [],
  )
  const targets = engine
    ? holdings.positions.filter((p) =>
        direction === "in" ? !p.exitOnly && !unready.has(p.featureId) : held(p),
      )
    : []
  const selected = targets.find((t) => t.featureId === picked)?.featureId ?? targets[0]?.featureId
  const entry = registry?.positions.find((p) => p.featureId === selected)
  const portal = entry?.position.portal
  const riskText = entry?.display?.riskText
  const deployment = useMemo(() => (portal ? async () => ({ portal }) : escrowDeployment), [portal])
  const holding = holdings.positions.find((p) => p.featureId === selected)
  const figure = holding?.figure
  const engineQuote = useCallback(
    async (direction: SavingsDirection, amount: bigint, tipsOnTop = false): Promise<MoveQuote> => {
      if (!service || !selected || !figure) throw new WalletError("wallet.notReady")
      try {
        const quote = await service.quote(selected, direction, amount, { tipsOnTop })
        return { ...positionQuoteFigures(quote, figure, DEFAULT_DECIMALS), withdrawalFee: 0n }
      } catch (err) {
        if (err instanceof VaultTipExceedsAmountError) throw new SavingsFeeError(err.tips)
        throw err
      }
    },
    [service, selected, figure],
  )
  const quoteOnTop = useCallback((amount: bigint) => engineQuote("in", amount, true), [engineQuote])
  if (!engine) {
    return {
      targets: [],
      position: escrow.position,
      deployment: escrowDeployment,
      quote: escrow.quote,
      move: async (direction, amount, onStage) => {
        await escrow.move(direction, amount, onStage)
      },
    }
  }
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
      if (!service || !selected) throw new WalletError("wallet.notReady")
      // The route is built and the burn signed inside one call: nothing is left to cancel.
      onStage("proving")
      await (direction === "in"
        ? service.add(selected, amount)
        : service.withdraw(selected, amount))
    },
  }
}
