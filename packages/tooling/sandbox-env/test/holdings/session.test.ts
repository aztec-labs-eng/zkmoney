// A move takes the first rail that holds its holding, so the session binds the executor's first.
import type { ExecutorHolding, SkyEscrowHolding } from "@obsidion/core/oxide"
import { describe, expect, it } from "vitest"
import { holdingRails } from "../../scripts/holdings/session"

const VAULT = { id: "vault", rail: "executor" } as ExecutorHolding
const SKY_VIEW = { id: "sky", rail: "executor" } as ExecutorHolding
const SKY = { id: "sky", rail: "skyEscrow", executorView: SKY_VIEW } as SkyEscrowHolding
const ESCROW_ONLY = { id: "sky-old", rail: "skyEscrow" } as SkyEscrowHolding
const ROUTES = { executor: { rail: "executor" }, sky: { rail: "skyEscrow" } }

describe("holdingRails", () => {
  it("binds the vaults and Sky's executor views on the executor first, then Sky's escrows", () => {
    const rails = holdingRails([VAULT, SKY, ESCROW_ONLY], new Set(), ROUTES as never)
    expect(rails.map((bound) => bound((rail): unknown[] => [rail.routes, rail.holdings]))).toEqual([
      [ROUTES.executor, [VAULT, SKY_VIEW]],
      [ROUTES.sky, [SKY, ESCROW_ONLY]],
    ])
  })
})
