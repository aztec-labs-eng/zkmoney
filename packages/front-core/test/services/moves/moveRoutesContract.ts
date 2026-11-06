// What every `MoveRoutes` must do, run against the fake in unit tests and against
// `sdkMoveRoutes` on the sandbox (test/e2e/sdkMoveRoutes.e2e.ts).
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
  /** Enough of the base's token for a move in. */
  amount: bigint
}

const NONCE = `0x${"3e".repeat(32)}` as Hex
const RECOVERY = `0x${"42".repeat(20)}` as const
const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export function moveRoutesContract(subject: () => Promise<MoveRoutesSubject>): void {
  it("reads the holding's executor and held token", async () => {
    const { routes, holding, adapters } = await subject()
    const { deployment } = await routes.read(holding, adapters)
    expect(sameAddress(deployment.executor, holding.executor.multiStepExecutor)).toBe(true)
    expect(sameAddress(deployment.held.token, holding.held.underlying)).toBe(true)
  })

  it("quotes a move whose route keeps the amount less its tips, above its minOut", async () => {
    const { routes, holding, adapters, amount } = await subject()
    const quote = await routes.quote(await routes.read(holding, adapters), "in", amount)
    expect(quote.amount).toBe(amount)
    expect(quote.routed + quote.relayerTip + quote.proverTip).toBeLessThanOrEqual(amount)
    expect(quote.minOut).toBeLessThanOrEqual(quote.expectedOut)
  })

  it("builds a withdrawal of the amount to the executor, ending in the portal deposit", async () => {
    const { routes, holding, adapters, amount } = await subject()
    const route = await routes.read(holding, adapters)
    const quote = await routes.quote(route, "in", amount)
    const move = routes.build(route, {
      direction: "in",
      minOut: quote.minOut,
      conversionMinOut: quote.conversionMinOut,
      recipientCommitment: await routes.commitment(new Fr(1n), AztecAddress.fromBigIntUnsafe(1n)),
      from: AztecAddress.fromBigIntUnsafe(1n),
      amount,
      proverTip: quote.proverTip,
      relayerTip: quote.relayerTip,
      recovery: { salt: new Fr(2n), account: RECOVERY },
      nonce: NONCE,
    })
    expect(sameAddress(move.operation.executor.toString(), route.deployment.executor)).toBe(true)
    expect(move.operation.amount).toBe(amount)
    expect(move.operation.userPayload.length).toBeGreaterThan(0)
    expect(move.calls.at(-1)?.call).toBe("portalDeposit")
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
        direction: "in",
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

  it("commits a deposit to its secret and recipient as one field", async () => {
    const { routes } = await subject()
    const commitment = await routes.commitment(new Fr(1n), AztecAddress.fromBigIntUnsafe(1n))
    expect(commitment).toMatch(/^0x[0-9a-f]{64}$/)
  })
}
