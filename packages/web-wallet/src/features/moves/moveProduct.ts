/**
 * What a product that moves funds between Main and its holdings gives the shared move sheet, rows
 * and burns: the holdings it shows, its words, and the name its moves report under.
 */
import type { HoldingKind } from "@obsidion/core/oxide"
import type { ReadonlyStore } from "@obsidion/front-core"
import type {
  Holdings,
  HoldingsRegistry,
  HoldingValue,
  YieldValues,
} from "@obsidion/front-core/holdings"
import type { StatusLabel } from "@obsidion/web-ds"
import type { Template } from "../../lib/fmt"
import type { OperationFlow } from "../operations/operations"

/** The session's holding stores a product reads its own from. */
export interface HoldingStores {
  holdings: Holdings
  yieldValues: ReadonlyStore<YieldValues>
  spotValues: ReadonlyStore<HoldingValue[]>
}

export interface ProductHoldings {
  registry: ReadonlyStore<HoldingsRegistry | undefined>
  values: ReadonlyStore<YieldValues | readonly HoldingValue[]>
}

export interface MoveProductCopy {
  /** The product's account: the end of a move that is not Main. */
  account: string
  title: { in: string; out: string }
  /** The selector of the holding a move goes into or out of. */
  holding: string
  /** Opens the terms a move in accepts. */
  governedBy: string
  /** A move's state from its burn until the credit. */
  moving: { in: StatusLabel; out: StatusLabel }
  /** What the tray and the bell call a move while it sends. */
  summary: { in: Template<"amount">; out: string }
  /** A move's feed row on Main's list. */
  row: { in: string; out: string }
  /** A move in's rate and how long it takes to earn back its fee; absent where nothing accrues. */
  rate?: { apy: Template<"apy">; unavailable: string; payback: Template<"apy" | "time" | "fee"> }
}

export interface MoveProduct {
  /** The holdings it shows. */
  kind: HoldingKind
  /** Its moves' operation flow, proving outcome, and analytics action namespace (`<flow>:move`). */
  flow: Extract<OperationFlow, "savings" | "invest">
  holdings(stores: HoldingStores): ProductHoldings
  copy: MoveProductCopy
}

/** The values of a product's holdings, whatever shape its store keeps them in. */
export const holdingValues = (
  values: YieldValues | readonly HoldingValue[],
): readonly HoldingValue[] => ("holdings" in values ? values.holdings : values)

/** The product that shows holdings of `kind`; the first where none does. */
export const productOf = (
  products: readonly [MoveProduct, ...MoveProduct[]],
  kind: HoldingKind | undefined,
): MoveProduct => products.find((p) => p.kind === kind) ?? products[0]
