// What every `MoveRoutes` must do, run against the fakes in unit tests, against `skyEscrowRoutes`
// over a fake L1, and against `sdkMoveRoutes` on the sandbox (test/e2e/sdkMoveRoutes.e2e.ts).
import { expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { HoldingAdapters } from "@obsidion/sdk"
import type { Hex } from "viem"
import type { ReadyHolding } from "../../../src/core/services/holdings/listHoldings"
import type { MoveRoutes } from "../../../src/core/services/moves/types"

export interface MoveRoutesSubject {
  routes: MoveRoutes
  holding: ReadyHolding
  adapters: HoldingAdapters
  /** Enough of the token a move burns: the base's on the executor rail, the held on the escrow's. */
  amount: bigint
}

const NONCE = `0x${"3e".repeat(32)}` as Hex
const RECOVERY = `0x${"42".repeat(20)}` as const
const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The escrow rail only moves out; the executor rail's contract moves in. */
const directionOf = (holding: ReadyHolding) => (holding.rail === "executor" ? "in" : "out")

export function moveRoutesContract(subject: () => Promise<MoveRoutesSubject>): void {
  it("reads the holding's bridges and held token", async () => {
    const { routes, holding, adapters } = await subject()
    const { deployment } = await routes.read(holding, adapters)
    expect(sameAddress(deployment.held.token, holding.held.underlying)).toBe(true)
    expect(sameAddress(deployment.held.portal, holding.held.portal)).toBe(true)
    expect(sameAddress(deployment.base.portal, holding.base.portal)).toBe(true)
  })

  it("quotes a move whose route keeps the amount less its tips, above its minOut", async () => {
    const { routes, holding, adapters, amount } = await subject()
    const direction = directionOf(holding)
    const quote = await routes.quote(await routes.read(holding, adapters), direction, amount)
    expect(quote.amount).toBe(amount)
    expect(quote.routed + quote.relayerTip + quote.proverTip).toBeLessThanOrEqual(amount)
    expect(quote.minOut).toBeLessThanOrEqual(quote.expectedOut)
  })

  it("builds a withdrawal of the amount to its target, ending in the portal deposit", async () => {
    const { routes, holding, adapters, amount } = await subject()
    const direction = directionOf(holding)
    const route = await routes.read(holding, adapters)
    const quote = await routes.quote(route, direction, amount)
    const move = routes.build(
      route,
      {
        direction,
        minOut: quote.minOut,
        conversionMinOut: quote.conversionMinOut,
        recipientCommitment: await routes.commitment(new Fr(1n), AztecAddress.fromBigIntUnsafe(1n)),
        from: AztecAddress.fromBigIntUnsafe(1n),
        amount,
        proverTip: quote.proverTip,
        relayerTip: quote.relayerTip,
        recovery: { salt: new Fr(2n), account: RECOVERY },
        nonce: NONCE,
      },
      quote,
    )
    expect(move.target).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect(move.payloadBytes).toBeGreaterThan(0)
    if (holding.rail === "executor") {
      expect(sameAddress(move.target, holding.executor.multiStepExecutor)).toBe(true)
      expect(move.calls.at(-1)?.call).toBe("portalDeposit")
      expect(move.withdrawal.multiStep).toBeDefined()
      expect(move.escrow).toBeUndefined()
    } else {
      expect(sameAddress(move.escrow!.address, move.target)).toBe(true)
      expect(sameAddress(move.escrow!.factory, holding.escrow.factory)).toBe(true)
      expect(move.calls.at(-1)?.call).toBe("deployAndExecute")
      expect(move.withdrawal.escrow).toBeDefined()
    }
  })

  it("finds the block at a time, and the head for a time L1 has not reached", async () => {
    const { routes } = await subject()
    const head = await routes.head()
    expect(await routes.blockAt(Date.now() + 24 * 60 * 60_000)).toBe(head)
    expect(await routes.blockAt(0)).toBeLessThanOrEqual(head)
  })

  it("finds no deposit for a commitment no route made, and reads the terms", async () => {
    const { routes, holding, adapters } = await subject()
    const route = await routes.read(holding, adapters)
    const fromBlock = await routes.head()
    const commitment = `0x00${"5a".repeat(31)}` as Hex
    expect(
      await routes.findDeposit(route, {
        direction: directionOf(holding),
        recipientCommitment: commitment,
        fromBlock,
      }),
    ).toBe(undefined)
    expect(await routes.released(route, "in", `0x${"5a".repeat(32)}`)).toBe(false)
    const limits = await routes.limits(route)
    expect(limits.maxDeposit).toBeGreaterThanOrEqual(0n)
    expect(limits.maxRedeem).toBeGreaterThanOrEqual(0n)
    expect(await routes.assetsOf(route, 0n)).toBe(0n)
  })

  it("owns no burn of another port, and an escrow move has not run before its escrow", async () => {
    const { routes, holding, adapters } = await subject()
    const route = await routes.read(holding, adapters)
    const burn = {
      txHash: "0x01",
      timestampMs: 0,
      withdrawalId: `0x${"01".repeat(32)}` as Hex,
      executor: `0x${"e9".repeat(20)}` as const,
      amount: 1n,
      nonce: NONCE,
      calls: [],
      payloadBytes: 0,
      destination: `0x${"d9".repeat(20)}` as const,
      recipientCommitment: `0x${"0c".repeat(32)}` as Hex,
    }
    const other = { factory: `0x${"fb".repeat(20)}` as const, address: burn.destination, tip: 1n }
    expect(routes.owns(route, burn)).toBe(false)
    expect(routes.owns(route, { ...burn, escrow: other })).toBe(false)
    const outcome = await routes.outcome(route, { escrow: undefined }, { from: 0n, to: 9n })
    expect(outcome?.kind).toBe(holding.rail === "executor" ? "ran" : undefined)
  })

  it("commits a deposit to its secret and recipient as one field", async () => {
    const { routes } = await subject()
    const commitment = await routes.commitment(new Fr(1n), AztecAddress.fromBigIntUnsafe(1n))
    expect(commitment).toMatch(/^0x[0-9a-f]{64}$/)
  })
}
