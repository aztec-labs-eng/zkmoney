/** The `CardVaults` port over the vault service of one account. */
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import type { CardVault } from "@zkmoney-card/wallet"
import { WalletError } from "../../engine/errors"
import type { Database } from "../../engine/store/database"
import { persistentStore } from "../../engine/store/persistentStore"
import type { CardholderService, CardVaults } from "../cardholderService"
import type { CardVaultService } from "./cardVaultService"

/**
 * A withdrawal request of a card's vault. The vault's `withdraw` needs the block of the request,
 * and only this device keeps it: a new device does not find a request that another device made.
 */
interface CardWithdrawalRecord {
  cardId: string
  requestBlock: number
  amount: bigint
  withdrawableAt: number
}

export interface CardVaultsDeps {
  service: CardVaultService
  /** The registration of a new vault goes through the cardholder API and the card service. */
  cardholder(): Promise<CardholderService>
  /** The account's database. It keeps the withdrawal requests. */
  db: Database
}

export function createCardVaults({ service, cardholder, db }: CardVaultsDeps): CardVaults {
  const requests = persistentStore<CardWithdrawalRecord>(db, {
    prefix: "acct/cardWithdrawals",
    version: 1,
    id: (record) => record.cardId,
    load: "all",
  })
  const vaults = new Map<string, Promise<CardVault>>()
  /** The vault of a card, registered in the PXE once per card. */
  const vaultOf = (cardId: string) => {
    let vault = vaults.get(cardId)
    if (!vault) {
      vault = service.vaultOf(cardId)
      vault.catch(() => vaults.delete(cardId))
      vaults.set(cardId, vault)
    }
    return vault
  }
  const deployed = async (cardId: string) => {
    const vault = await vaultOf(cardId)
    if (!(await service.isDeployed(vault))) throw new WalletError("card.notFound", cardId)
    return vault
  }

  return {
    async read(cardId) {
      const vault = await vaultOf(cardId)
      if (!(await service.isDeployed(vault))) return { set: false }
      const [{ available, held }, request] = await Promise.all([
        service.balances(vault),
        requests.get(cardId),
      ])
      return {
        set: true,
        available,
        held,
        ...(request && {
          withdrawal: { amount: request.amount, withdrawableAt: request.withdrawableAt },
        }),
      }
    },

    async setUp(cardId) {
      const vault = await vaultOf(cardId)
      if (!(await service.isDeployed(vault))) await service.deploy(vault)
      // A registration the card service has answers `served`, so a second call changes nothing.
      const prepared = await service.prepareRegistration(vault)
      const api = await cardholder()
      const grant = await api.vaultGrant(cardId, prepared.commitment)
      await api.registerVault(prepared.json, grant)
    },

    async deposit(cardId, amount) {
      await service.deposit(await deployed(cardId), amount)
    },

    async withdraw(cardId, amount) {
      const vault = await deployed(cardId)
      const request = await requests.get(cardId)
      if (request?.amount === amount) {
        if ((await service.chainTime()) < request.withdrawableAt)
          throw new WalletError(
            "card.withdrawalNotReady",
            new Date(request.withdrawableAt).toISOString(),
          )
        await service.withdraw(vault, BlockNumber(request.requestBlock))
        await requests.remove(cardId)
        return
      }
      const { blockNumber, withdrawableAt } = await service.requestWithdrawal(vault, amount)
      await requests.put({ cardId, requestBlock: blockNumber, amount, withdrawableAt })
    },
  }
}
