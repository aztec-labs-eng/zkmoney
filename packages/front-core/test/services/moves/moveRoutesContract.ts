// The cases every `MoveRoutes` implementation passes.
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { isAddressEqual, type Address, type Hash, type Hex } from "viem"
import { expect, it } from "vitest"
import type { MoveDirection, MoveLimits } from "../../../src/engine/moveTransition"
import type {
  BuiltBurn,
  L1Call,
  MoveBurn,
  MoveRoute,
  MoveRoutes,
  RailMove,
  RecoveryKeys,
  RouteHolding,
} from "../../../src/core/services/moves/types"

export interface L1Tx {
  txHash: Hash
  blockNumber: bigint
}

/** What a case makes happen on L1, each in a new block. */
export interface MoveL1 {
  /** Mines an empty block. */
  mine(): Promise<{ number: bigint; timeMs: number }>
  /** A portal deposit of `amount` committed to `recipientCommitment`. */
  deposit(portal: Address, recipientCommitment: Hex, amount: bigint): Promise<L1Tx>
  /** `portal` spends `withdrawalId`, as a release does. */
  release(portal: Address, withdrawalId: Hex): Promise<L1Tx>
  /** A relayer runs the burn's escrow. */
  run(burn: BuiltBurn<"skyEscrow">): Promise<L1Tx>
  /** Any account sends `call`. */
  send(call: L1Call): Promise<L1Tx>
}

export interface MoveRoutesSubject<L1 extends MoveL1> {
  /** A fresh L1 for one case. */
  l1(): L1 | Promise<L1>
  routes(l1: L1): MoveRoutes
  holding: RouteHolding
  /** Enough of the burned token for a move either way. */
  amount: bigint
  /** A token `token` reads, and what it reads. */
  token: { address: Address; symbol: string; decimals: number }
  /** What `limits` reads for the holding's terms. */
  limits: MoveLimits
  keys: RecoveryKeys
}

export const NONCE = `0x${"3e".repeat(32)}` as Hex
const OTHER_FACTORY = `0x${"fb".repeat(20)}` as Address
const RECIPIENT = `0x${"0d".repeat(20)}` as Address
const WITHDRAWAL = `0x${"5a".repeat(32)}` as Hex
const DAY_MS = 24 * 60 * 60_000

/** `in` deposits into the held bridge's portal from the base's; `out` the other way. */
const portals = (holding: RouteHolding, direction: MoveDirection) => {
  const [source, destination] =
    direction === "in" ? [holding.base, holding.held] : [holding.held, holding.base]
  return { source: source.portal as Address, destination: destination.portal as Address }
}

function escrowBurn(built: BuiltBurn): BuiltBurn<"skyEscrow"> {
  if (built.rail !== "skyEscrow") throw new Error(`a ${built.rail} burn pays no escrow`)
  return built
}

/** The move record of a built burn, as its build saves it. */
function moveOf<Rail extends BuiltBurn["rail"]>(
  built: BuiltBurn<Rail>,
  holding: RouteHolding,
  direction: MoveDirection,
  amount: bigint,
): RailMove<Rail> {
  return {
    ...built,
    id: "move-1",
    holdingId: holding.id,
    direction,
    amount,
    nonce: NONCE,
    recipientCommitment: `0x${"0c".repeat(32)}`,
    scanFrom: 0n,
    phase: "burned",
    startTime: 0,
  }
}

export function moveRoutesContract<L1 extends MoveL1>(subject: MoveRoutesSubject<L1>): void {
  const { holding, amount } = subject
  const open = async () => {
    const l1 = await subject.l1()
    const routes = subject.routes(l1)
    return { l1, routes, route: await routes.read(holding) }
  }
  const build = async (routes: MoveRoutes, route: MoveRoute, direction: MoveDirection) => {
    const quote = await routes.quote(route, direction, amount)
    const recipientCommitment = await routes.commitment(
      new Fr(1n),
      AztecAddress.fromBigIntUnsafe(1n),
    )
    const args = {
      direction,
      amount,
      from: AztecAddress.fromBigIntUnsafe(1n),
      nonce: NONCE,
      recipientCommitment,
      recovery: { salt: subject.keys.salt, account: subject.keys.account },
    }
    return routes.build(route, args, quote)
  }

  it("reads the portal and L1 token of the holding's two bridges", async () => {
    const { route } = await open()
    expect(isAddressEqual(route.base.portal, holding.base.portal as Address)).toBe(true)
    expect(isAddressEqual(route.base.token, holding.base.underlying as Address)).toBe(true)
    expect(isAddressEqual(route.held.portal, holding.held.portal as Address)).toBe(true)
    expect(isAddressEqual(route.held.token, holding.held.underlying as Address)).toBe(true)
  })

  it("quotes either way less than the burn, with floors at or below its figures", async () => {
    const { routes, route } = await open()
    for (const direction of ["in", "out"] as const) {
      const quote = await routes.quote(route, direction, amount)
      expect(quote.routed).toBeGreaterThan(0n)
      expect(quote.routed + quote.relayerTip).toBeLessThanOrEqual(amount)
      expect(quote.minOut).toBeLessThanOrEqual(quote.expectedOut)
      expect(quote.conversionMinOut).toBeLessThanOrEqual(quote.conversionOut)
    }
  })

  it("builds a burn of its rail; an escrow burn pays the escrow its withdrawal names", async () => {
    const { routes, route } = await open()
    const built = await build(routes, route, "in")
    expect(built.rail).toBe(holding.rail)
    if (built.rail !== "skyEscrow") return
    expect(isAddressEqual(built.target, built.escrow.address)).toBe(true)
    expect(built.withdrawal.escrow?.escrow.toString().toLowerCase()).toBe(
      built.target.toLowerCase(),
    )
  })

  it("commits a deposit to a 32-byte field, one per secret and recipient", async () => {
    const { routes } = await open()
    const recipient = AztecAddress.fromBigIntUnsafe(1n)
    const commitment = await routes.commitment(new Fr(1n), recipient)
    expect(commitment).toMatch(/^0x[0-9a-f]{64}$/)
    expect(await routes.commitment(new Fr(1n), recipient)).toBe(commitment)
    expect(await routes.commitment(new Fr(2n), recipient)).not.toBe(commitment)
    const other = AztecAddress.fromBigIntUnsafe(2n)
    expect(await routes.commitment(new Fr(1n), other)).not.toBe(commitment)
  })

  it("finds a deposit by commitment on the destination portal, only in its block", async () => {
    const { l1, routes, route } = await open()
    const commitment = `0x00${"5c".repeat(31)}` as Hex
    const made = await l1.deposit(portals(holding, "in").destination, commitment, 98n)
    const after = await l1.mine()
    const at = { from: made.blockNumber, to: made.blockNumber }
    expect(await routes.findDeposit(route, "in", commitment, at)).toMatchObject({
      txHash: made.txHash,
      blockNumber: made.blockNumber,
      deposit: { amount: 98n },
    })
    const later = { from: made.blockNumber + 1n, to: after.number }
    expect(await routes.findDeposit(route, "in", commitment, later)).toBeUndefined()
    const before = { from: 0n, to: made.blockNumber - 1n }
    expect(await routes.findDeposit(route, "in", commitment, before)).toBeUndefined()
    expect(await routes.findDeposit(route, "out", commitment, at)).toBeUndefined()
    const other = `0x00${"6d".repeat(31)}` as Hex
    expect(await routes.findDeposit(route, "in", other, at)).toBeUndefined()
  })

  it("reads a burn's release as spent only on its source portal", async () => {
    const { l1, routes, route } = await open()
    expect(await routes.released(route, "in", WITHDRAWAL)).toBe(false)
    await l1.release(portals(holding, "in").source, WITHDRAWAL)
    expect(await routes.released(route, "in", WITHDRAWAL)).toBe(true)
    expect(await routes.released(route, "out", WITHDRAWAL)).toBe(false)
  })

  it("owns the burns its route builds, and none of another factory or rail", async () => {
    const { routes, route } = await open()
    const built = await build(routes, route, "in")
    const read = {
      txHash: `0x${"01".repeat(32)}`,
      timestampMs: 0,
      withdrawalId: WITHDRAWAL,
      amount,
      nonce: NONCE,
      recipientCommitment: `0x${"0c".repeat(32)}` as Hex,
    }
    const burn: MoveBurn = { ...read, ...built }
    expect(routes.owns(route, burn)).toBe(true)
    if (built.rail === "skyEscrow") {
      const elsewhere = { ...built.escrow, factory: OTHER_FACTORY }
      expect(routes.owns(route, { ...read, rail: "skyEscrow", escrow: elsewhere })).toBe(false)
      expect(routes.owns(route, { ...read, rail: "executor" })).toBe(false)
    }
  })

  it.runIf(holding.rail === "skyEscrow")(
    "reads an escrow's run only over the blocks that hold it",
    async () => {
      const { l1, routes, route } = await open()
      const built = escrowBurn(await build(routes, route, "in"))
      const head = await routes.head()
      expect(await routes.outcome(route, built, { from: 0n, to: head })).toBeUndefined()
      const ran = await l1.run(built)
      const after = await l1.mine()
      const at = { from: ran.blockNumber, to: ran.blockNumber }
      expect(await routes.outcome(route, built, at)).toEqual({ kind: "ran" })
      const later = { from: ran.blockNumber + 1n, to: after.number }
      expect(await routes.outcome(route, built, later)).toBeUndefined()
    },
  )

  it.runIf(holding.rail === "skyEscrow")(
    "recovers an unrun escrow's base token to an address, which its outcome then reads",
    async () => {
      const { l1, routes, route } = await open()
      const built = escrowBurn(await build(routes, route, "in"))
      if (!routes.recover) throw new Error("the escrow rail recovers")
      const move = moveOf(built, holding, "in", amount)
      const sent = await l1.send(await routes.recover(route, move, subject.keys, RECIPIENT))
      const at = { from: sent.blockNumber, to: sent.blockNumber }
      const outcome = await routes.outcome(route, built, at)
      if (outcome?.kind !== "recovered") throw new Error(`the escrow's outcome is ${outcome?.kind}`)
      expect(outcome).toMatchObject({ txHash: sent.txHash, blockNumber: sent.blockNumber })
      expect(isAddressEqual(outcome.to, RECIPIENT)).toBe(true)
      expect(isAddressEqual(outcome.token, route.base.token)).toBe(true)
    },
  )

  it.runIf(holding.rail === "skyEscrow")(
    "reads a run over a recovery of the same escrow in one range",
    async () => {
      const { l1, routes, route } = await open()
      const built = escrowBurn(await build(routes, route, "in"))
      if (!routes.recover) throw new Error("the escrow rail recovers")
      const move = moveOf(built, holding, "in", amount)
      const recovery = await routes.recover(route, move, subject.keys, RECIPIENT)
      const ran = await l1.run(built)
      const sent = await l1.send(recovery)
      const range = { from: ran.blockNumber, to: sent.blockNumber }
      expect(await routes.outcome(route, built, range)).toEqual({ kind: "ran" })
    },
  )

  it("reads the terms' limits, and that no shares redeem for nothing", async () => {
    const { routes, route } = await open()
    expect(await routes.limits(route)).toEqual(subject.limits)
    expect(await routes.assetsOf(route, 0n)).toBe(0n)
  })

  it("reads a token's symbol and decimals", async () => {
    const { routes } = await open()
    const { address, symbol, decimals } = subject.token
    expect(await routes.token(address)).toEqual({ symbol, decimals })
  })

  it("finds the first block at or after a time, or the head before L1 reaches it", async () => {
    const { l1, routes } = await open()
    const first = await l1.mine()
    const second = await l1.mine()
    expect(await routes.head()).toBe(second.number)
    expect(await routes.blockAt(first.timeMs)).toBe(first.number)
    expect(await routes.blockAt(first.timeMs + 1)).toBe(second.number)
    expect(await routes.blockAt(second.timeMs + DAY_MS)).toBe(second.number)
  })
}
