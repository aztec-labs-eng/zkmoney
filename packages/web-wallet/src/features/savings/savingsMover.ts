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
import { positionQuoteFigures, sharesUsd } from "@obsidion/front-core/positions"
import type { PositionHolding } from "@obsidion/front-core/positions"
import { VaultTipExceedsAmountError } from "@obsidion/sdk"
import type { Address } from "viem"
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
  /** The picked position's token is the wrapped native token, which can leave to L1 as ETH. */
  native: boolean
  /** A move out of `amount` paid to `recipient` on L1 as ETH. */
  quoteToL1(amount: bigint, recipient: Address): Promise<MoveQuote>
  moveToL1(
    amount: bigint,
    recipient: Address,
    onStage: (stage: SavingsMoveStage) => void,
  ): Promise<void>
}

/** Savings moves vault positions; Invest moves token positions. */
export type MoverKind = "vault" | "token"

const escrowDeployment = () => getSavingsTuple(getConfig())

/** Sky's escrow holds no wrapped native token. */
const noL1 = async (): Promise<never> => {
  throw new WalletError("position.notNative")
}

const held = (p: PositionHolding) => (p.shares ?? 0n) > 0n

/** The move sheet's positions of `kind` for `direction`, and the one `picked`; the first by default. */
export function useSavingsMover(
  direction: SavingsDirection,
  picked: string | undefined,
  kind: MoverKind = "vault",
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
  const listed = kind === "token" ? holdings.tokens : holdings.positions
  const targets = engine
    ? listed.filter((p) =>
        direction === "in" ? !p.exitOnly && !unready.has(p.featureId) : held(p),
      )
    : []
  const selected = targets.find((t) => t.featureId === picked)?.featureId ?? targets[0]?.featureId
  const entry = registry?.positions.find((p) => p.featureId === selected)
  const portal = entry?.position.portal
  const riskText = entry?.display?.riskText
  const deployment = useMemo(() => (portal ? async () => ({ portal }) : escrowDeployment), [portal])
  const holding = listed.find((p) => p.featureId === selected)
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
  const quoteToL1 = useCallback(
    async (amount: bigint, recipient: Address): Promise<MoveQuote> => {
      if (!service || !selected || !figure) throw new WalletError("wallet.notReady")
      const { relayerTip: tip } = await service.quoteSend(selected, amount, {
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
  if (!engine) {
    return {
      targets: [],
      position: escrow.position,
      deployment: escrowDeployment,
      quote: escrow.quote,
      move: async (direction, amount, onStage) => {
        await escrow.move(direction, amount, onStage)
      },
      native: false,
      quoteToL1: noL1,
      moveToL1: noL1,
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
    native: !!figure?.native,
    quoteToL1,
    async moveToL1(amount, recipient, onStage) {
      if (!service || !selected) throw new WalletError("wallet.notReady")
      onStage("proving")
      await service.send(selected, amount, { recipient, native: true })
    },
  }
}
