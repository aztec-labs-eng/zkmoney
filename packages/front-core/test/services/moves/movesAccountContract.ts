// The cases every `MovesAccount` implementation passes.
import { expect, it } from "vitest"
import type {
  DepositClaim,
  MoveRoutes,
  MovesAccount,
  RouteHolding,
} from "../../../src/core/services/moves/types"
import { NONCE, type MoveL1 } from "./moveRoutesContract"

export interface MovesAccountSubject<L1 extends MoveL1> {
  l1(): L1 | Promise<L1>
  routes(l1: L1): MoveRoutes
  /** An account holding at least `amount` on the holding's base bridge. */
  account(l1: L1): MovesAccount | Promise<MovesAccount>
  holding: RouteHolding
  amount: bigint
  /** A deposit to `account` on the holding's held bridge that it has not claimed. */
  claimable(l1: L1, account: MovesAccount): Promise<DepositClaim>
}

export function movesAccountContract<L1 extends MoveL1>(subject: MovesAccountSubject<L1>): void {
  const { holding, amount } = subject
  const open = async () => {
    const l1 = await subject.l1()
    const routes = subject.routes(l1)
    return { l1, routes, account: await subject.account(l1), route: await routes.read(holding) }
  }
  const burnIn = async (
    { routes, account, route }: Awaited<ReturnType<typeof open>>,
    onTxHash: (txHash: string) => Promise<void> = async () => undefined,
  ) => {
    const salts = account.salts(NONCE, holding.rail)
    const recipientCommitment = await routes.commitment(salts.recipient, account.address)
    const quote = await routes.quote(route, "in", amount)
    const built = routes.build(
      route,
      {
        direction: "in",
        amount,
        from: account.address,
        nonce: NONCE,
        recipientCommitment,
        recovery: { salt: salts.recovery, account: account.recoveryAccount },
      },
      quote,
    )
    const request = { ...built, operationId: "op-1", source: holding.base, amount }
    const result = await account.burn(request, onTxHash)
    return { built, recipientCommitment, result }
  }

  it("burns the amount from its source only once the handler of its hash resolves", async () => {
    const opened = await open()
    const before = await opened.account.balance(holding.base)
    const handed: string[] = []
    const entered = Promise.withResolvers<void>()
    const held = Promise.withResolvers<void>()
    const burning = burnIn(opened, async (hash) => {
      handed.push(hash)
      entered.resolve()
      await held.promise
    })
    await entered.promise
    expect(await opened.account.balance(holding.base)).toBe(before)
    expect(await Promise.race([burning.then(() => "sent"), Promise.resolve("held")])).toBe("held")
    held.resolve()
    const { result } = await burning
    expect(handed).toEqual([result.txHash])
    expect(await opened.account.balance(holding.base)).toBe(before - amount)
  })

  it("reads back a burn it sent as its rail's, from that bridge, owned by its route", async () => {
    const opened = await open()
    const { account, routes, route } = opened
    const { built, recipientCommitment, result } = await burnIn(opened)
    const mine = (burns: readonly { txHash: string }[]) =>
      burns.filter((burn) => burn.txHash === result.txHash)
    const [burn, ...more] = mine(await account.moveBurns(holding.base, holding.rail))
    expect(more).toEqual([])
    expect(burn).toMatchObject({ amount, nonce: NONCE, recipientCommitment, rail: built.rail })
    expect(burn && routes.owns(route, burn)).toBe(true)
    expect(mine(await account.moveBurns(holding.held, holding.rail))).toEqual([])
    const otherRail = holding.rail === "skyEscrow" ? "executor" : "skyEscrow"
    expect(mine(await account.moveBurns(holding.base, otherRail))).toEqual([])
  })

  it("credits a deposit's claim once, however often it is claimed", async () => {
    const { l1, account } = await open()
    const deposit = await subject.claimable(l1, account)
    const before = await account.balance(holding.held)
    await account.claim(holding.held, deposit)
    await account.claim(holding.held, deposit)
    expect(await account.balance(holding.held)).toBe(before + deposit.amount)
  })
}
