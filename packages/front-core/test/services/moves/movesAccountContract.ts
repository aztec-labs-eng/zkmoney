// The cases every `MovesAccount` implementation passes.
import { isAddressEqual } from "viem"
import { expect, it } from "vitest"
import type { MoveQuote } from "../../../src/engine/moveTransition"
import type {
  DepositClaim,
  MoveRoute,
  MoveRoutes,
  MovesAccount,
  RouteHolding,
} from "../../../src/core/services/moves/types"
import { NONCE, OTHER_NONCE, type MoveL1 } from "./moveRoutesContract"

export interface MovesAccountSubject<
  L1 extends MoveL1,
  H extends RouteHolding,
  R extends MoveRoute,
  Q extends MoveQuote,
> {
  l1: () => L1 | Promise<L1>
  routes: (l1: L1) => MoveRoutes<H, R, Q>
  /** An account holding at least twice `amount` on the holding's base bridge. */
  account: (l1: L1) => MovesAccount | Promise<MovesAccount>
  holding: H
  amount: bigint
  /** A deposit to `account` on the holding's held bridge that it has not claimed. */
  claimable: (l1: L1, account: MovesAccount) => Promise<DepositClaim>
  /** Withholds a burn's tx effect from the node; the returned call indexes it. */
  unindex: (l1: L1, txHash: string) => Promise<() => Promise<void>>
  /** The time, in ms, the harness's L2 stamped a burn's block with. */
  burnedAt: (l1: L1, txHash: string) => Promise<number>
}

/** How long the first burn in flight waits for the second to start. */
const SECOND_BURN_MS = 2_000

const ofTx = <B extends { txHash: string }>(burns: readonly B[], txHash: string) =>
  burns.filter((burn) => burn.txHash === txHash)

export function movesAccountContract<
  L1 extends MoveL1,
  H extends RouteHolding,
  R extends MoveRoute,
  Q extends MoveQuote,
>(subject: MovesAccountSubject<L1, H, R, Q>): void {
  const { holding, amount } = subject
  const otherRail = holding.rail === "skyEscrow" ? "executor" : "skyEscrow"
  const open = async () => {
    const l1 = await subject.l1()
    const routes = subject.routes(l1)
    return { l1, routes, account: await subject.account(l1), route: await routes.read(holding) }
  }
  const burnIn = async (
    { routes, account, route }: Awaited<ReturnType<typeof open>>,
    onTxHash: (txHash: string) => Promise<void> = async () => undefined,
    nonce = NONCE,
  ) => {
    const salts = account.salts(nonce, holding.rail)
    const recipientCommitment = await routes.commitment(salts.recipient, account.address)
    const quote = await routes.quote(route, "in", amount)
    const built = routes.build(
      route,
      {
        direction: "in",
        amount,
        from: account.address,
        nonce,
        recipientCommitment,
        recovery: { salt: salts.recovery, account: account.recoveryAccount },
      },
      quote,
    )
    const request = {
      ...built,
      operationId: `op-${nonce}`,
      withdrawalLocalId: `wdraw-${nonce}`,
      source: holding.base,
      amount,
    }
    const result = await account.burn(request, onTxHash)
    return { built, recipientCommitment, result }
  }

  it("derives the same salts for a nonce, and others for another nonce or rail", async () => {
    const { account } = await open()
    const salts = account.salts(NONCE, holding.rail)
    expect(account.salts(NONCE, holding.rail)).toEqual(salts)
    expect(salts.recipient.equals(salts.recovery)).toBe(false)
    for (const other of [
      account.salts(OTHER_NONCE, holding.rail),
      account.salts(NONCE, otherRail),
    ]) {
      expect(other.recipient.equals(salts.recipient)).toBe(false)
      expect(other.recovery.equals(salts.recovery)).toBe(false)
    }
  })

  it("burns the amount from its source only once the handler of its hash resolves", async () => {
    const opened = await open()
    const before = await opened.account.balance(holding.base)
    const handed: string[] = []
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    let entered = () => {}
    const handling = new Promise<void>((resolve) => (entered = resolve))
    const burning = burnIn(opened, async (hash) => {
      handed.push(hash)
      entered()
      await held
    })
    await handling
    expect(await opened.account.balance(holding.base)).toBe(before)
    release()
    const { result } = await burning
    expect(handed).toEqual([result.txHash])
    expect(await opened.account.balance(holding.base)).toBe(before - amount)
  })

  it("gives two burns in flight at once their own hash and withdrawal id", async () => {
    const opened = await open()
    let entered = 0
    let secondStarted = () => {}
    const started = new Promise<void>((resolve) => (secondStarted = resolve))
    const hold = async () => {
      if (++entered === 2) {
        secondStarted()
        return
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<never>((_, reject) => {
        const stalled = new Error("the second burn did not start while the first was in flight")
        timer = setTimeout(() => reject(stalled), SECOND_BURN_MS)
      })
      try {
        await Promise.race([started, late])
      } finally {
        clearTimeout(timer)
      }
    }
    const sent = await Promise.all([burnIn(opened, hold), burnIn(opened, hold, OTHER_NONCE)])
    const hashes = sent.map(({ result }) => result.txHash)
    expect(new Set(hashes).size).toBe(2)
    const { burns } = await opened.account.moveBurns(holding.base, holding.rail)
    const ids = hashes.map((hash) => ofTx(burns, hash).map((burn) => burn.withdrawalId))
    expect(ids.map((of) => of.length)).toEqual([1, 1])
    expect(new Set(ids.flat()).size).toBe(2)
  })

  it("reads back a burn it sent as its rail's, from that bridge, owned by its route", async () => {
    const opened = await open()
    const { account, routes, route } = opened
    const { built, recipientCommitment, result } = await burnIn(opened)
    const mine = <B extends { txHash: string }>(burns: readonly B[]) => ofTx(burns, result.txHash)
    const [burn, ...more] = mine((await account.moveBurns(holding.base, holding.rail)).burns)
    if (!burn) throw new Error("the burn is not read back")
    expect(more).toEqual([])
    expect(burn).toMatchObject({ amount, nonce: NONCE, recipientCommitment, rail: built.rail })
    expect(burn.withdrawalId).toMatch(/^0x[0-9a-f]{64}$/)
    expect(burn.timestampMs).toBe(await subject.burnedAt(opened.l1, result.txHash))
    if (burn.rail === "skyEscrow")
      expect(isAddressEqual(burn.escrow.address, built.target)).toBe(true)
    expect(routes.owns(route, burn)).toBe(true)
    expect(mine((await account.moveBurns(holding.held, holding.rail)).burns)).toEqual([])
    expect(mine((await account.moveBurns(holding.base, otherRail)).burns)).toEqual([])
  })

  it("omits a burn the node has not indexed and says so, and reads it once it is", async () => {
    const opened = await open()
    const { l1, account } = opened
    const { result } = await burnIn(opened)
    const index = await subject.unindex(l1, result.txHash)
    const read = async () => {
      const { burns, unindexed } = await account.moveBurns(holding.base, holding.rail)
      return { burns: ofTx(burns, result.txHash), unindexed }
    }
    expect(await read()).toEqual({ burns: [], unindexed: true })
    await index()
    const { burns, unindexed } = await read()
    expect(burns.map((burn) => burn.txHash)).toEqual([result.txHash])
    expect(unindexed).toBe(false)
  })

  it("credits a deposit's claim once, however often it is claimed", async () => {
    const { l1, account } = await open()
    const deposit = await subject.claimable(l1, account)
    const before = await account.balance(holding.held)
    const { signal } = new AbortController()
    await account.claim(holding.held, deposit, signal)
    await account.claim(holding.held, deposit, signal)
    expect(await account.balance(holding.held)).toBe(before + deposit.amount)
  })
}
