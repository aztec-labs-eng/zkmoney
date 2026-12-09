/**
 * The case every `CardVaults` meets: the demo fake (web-wallet demoCard.test.ts) and the vault
 * service of a real account on the sandbox (cardVault.sandbox.test.ts). Thus the fake the screens
 * run on cannot drift from the vault.
 */
import { expect, it } from "vitest"
import type { CardVaults } from "../../src/card/cardholderService"

/** A card of one cardholder, with no vault yet, and a primary balance of 200 dollars or more. */
export interface CardVaultsWorld {
  vaults: CardVaults
  cardId: string
  /** Moves the time past the `withdrawableAt` of the card's withdrawal. */
  passDelay(withdrawableAt: number): Promise<void>
}

const DOLLAR = 10n ** 18n

export function cardVaultsContract(open: () => Promise<CardVaultsWorld>, timeout?: number) {
  it(
    "sets up a vault once, funds it, and withdraws after the delay",
    async () => {
      const { vaults, cardId, passDelay } = await open()
      expect(await vaults.read(cardId)).toEqual({ set: false })
      await expect(vaults.deposit(cardId, DOLLAR)).rejects.toMatchObject({ code: "card.notFound" })

      await vaults.setUp(cardId)
      await vaults.setUp(cardId)
      expect(await vaults.read(cardId)).toEqual({
        set: true,
        available: 0n,
        held: 0n,
        cardCredit: 0n,
      })

      await vaults.deposit(cardId, 200n * DOLLAR)
      expect(await vaults.read(cardId)).toEqual({
        set: true,
        available: 200n * DOLLAR,
        held: 0n,
        cardCredit: 0n,
      })

      await vaults.withdraw(cardId, 50n * DOLLAR)
      const requested = await vaults.read(cardId)
      expect(requested).toMatchObject({
        set: true,
        available: 200n * DOLLAR,
        withdrawal: { amount: 50n * DOLLAR, withdrawableAt: expect.any(Number) },
      })
      await expect(vaults.withdraw(cardId, 50n * DOLLAR)).rejects.toMatchObject({
        code: "card.withdrawalNotReady",
      })

      if (!requested.set || !requested.withdrawal) throw new Error("no withdrawal")
      await passDelay(requested.withdrawal.withdrawableAt)
      await vaults.withdraw(cardId, 50n * DOLLAR)
      expect(await vaults.read(cardId)).toEqual({
        set: true,
        available: 150n * DOLLAR,
        held: 0n,
        cardCredit: 0n,
      })
    },
    timeout,
  )
}
