/** The `CardVaults` port over the vault service of one account. */
import type { CardVault } from "@zkmoney-card/wallet"
import { WalletError } from "../../engine/errors"
import type { Database } from "../../engine/store/database"
import { persistentStore } from "../../engine/store/persistentStore"
import type { CardholderService, CardVaults } from "../cardholderService"
import type { CardVaultService } from "./cardVaultService"

/**
 * A withdrawal request of the account's vault, kept for the screen: the vault keeps the request
 * itself, and a new device does not show one that another device made.
 */
interface CardWithdrawalRecord {
  cardId: string
  requestBlock: number
  amount: bigint
  withdrawableAt: number
}

/** A card whose setup started on this device and whose registration has not answered yet. */
interface CardSetupRecord {
  cardId: string
}

export interface CardVaultsDeps {
  service: CardVaultService
  /** The registration of a vault goes through the User-Provider Proxy. */
  cardholder(): Promise<CardholderService>
  /** The public key (PEM) of the key store that the card service's Vault Manager opens vault keys with. */
  keyStorePem(): Promise<string>
  /** The account's database. It keeps the withdrawal requests and the unfinished setups. */
  db: Database
}

export function createCardVaults({
  service,
  cardholder,
  keyStorePem,
  db,
}: CardVaultsDeps): CardVaults {
  const requests = persistentStore<CardWithdrawalRecord>(db, {
    prefix: "acct/cardWithdrawals",
    version: 1,
    id: (record) => record.cardId,
    load: "all",
  })
  const setups = persistentStore<CardSetupRecord>(db, {
    prefix: "acct/cardSetups",
    version: 1,
    id: (record) => record.cardId,
    load: "all",
  })
  let opened: Promise<CardVault> | undefined
  /** The account's vault, registered in the PXE once. */
  const vaultOf = () => {
    if (!opened) {
      opened = service.vault()
      opened.catch(() => {
        opened = undefined
      })
    }
    return opened
  }
  /** The cards the vault holds, as this page found them. A card stays in a vault for good. */
  const held = new Set<string>()
  const holds = async (vault: CardVault, cardId: string) => {
    if (held.has(cardId)) return true
    const has = await service.hasCard(vault, cardId)
    if (has) held.add(cardId)
    return has
  }
  /** The vault when it is set for the card: deployed, the card added, the registration answered. */
  const setFor = async (cardId: string) => {
    const vault = await vaultOf()
    if (!(await service.isDeployed(vault))) return undefined
    if (await setups.get(cardId)) return undefined
    return (await holds(vault, cardId)) ? vault : undefined
  }
  const ready = async (cardId: string) => {
    const vault = await setFor(cardId)
    if (!vault) throw new WalletError("card.notFound", cardId)
    return vault
  }

  return {
    async read(cardId) {
      const vault = await setFor(cardId)
      if (!vault) return { set: false }
      const [{ available, held, cardCredit }, request] = await Promise.all([
        service.balances(vault),
        requests.get(cardId),
      ])
      return {
        set: true,
        available,
        held,
        cardCredit,
        ...(request && {
          withdrawal: { amount: request.amount, withdrawableAt: request.withdrawableAt },
        }),
      }
    },

    async setUp(cardId) {
      // Read the key store first: without it no step of the setup can finish.
      const pem = await keyStorePem()
      const vault = await vaultOf()
      await setups.put({ cardId })
      if (!(await service.isDeployed(vault))) await service.deploy(vault)
      if (!(await holds(vault, cardId))) {
        await service.addCard(vault, cardId)
        held.add(cardId)
      }
      // The proxy answers only when its Vault Manager finds the card in the vault on the L2.
      await (
        await cardholder()
      ).registerVault({
        vault: vault.instance.address.toString(),
        cardId,
        sealed: await service.seal(vault, pem),
      })
      await setups.remove(cardId)
    },

    async deposit(cardId, amount) {
      await service.deposit(await ready(cardId), amount)
    },

    async withdraw(cardId, amount) {
      const vault = await ready(cardId)
      const request = await requests.get(cardId)
      if (request?.amount === amount) {
        if ((await service.chainTime()) < request.withdrawableAt)
          throw new WalletError(
            "card.withdrawalNotReady",
            new Date(request.withdrawableAt).toISOString(),
          )
        await service.withdraw(vault)
        await requests.remove(cardId)
        return
      }
      const { blockNumber, withdrawableAt } = await service.requestWithdrawal(vault, amount)
      await requests.put({ cardId, requestBlock: blockNumber, amount, withdrawableAt })
    },
  }
}
