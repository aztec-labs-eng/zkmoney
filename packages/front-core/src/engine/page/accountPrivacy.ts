/**
 * Keeps the user's own L1 account out of the transactions a front sends. The account owns the
 * user's tag, so a transaction that names it tells everyone who made it.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { predictAccountAddressLocally } from "@obsidion/l1-contracts/account.js"
import type { Address, Hex } from "viem"
import { deriveBootstrapKey } from "../../oxide/oxideAccountKeys"
import type { L1ExitChannel, L1Exits } from "./page"

/** The unlocked user's account on the live deployment, whether or not L1 has it yet. */
export async function ownL1Account(
  auth: { getSecretKey(): Promise<Fr | undefined> },
  tuple: { read(): Promise<Pick<OxideEnvTuple, "accountFactory">> },
): Promise<Address | undefined> {
  const secret = await auth.getSecretKey()
  if (!secret) return undefined
  const { accountFactory } = await tuple.read()
  if (!accountFactory) return undefined
  return predictAccountAddressLocally(accountFactory as Address, deriveBootstrapKey(secret).address)
}

/**
 * `exits`, which refuse with `tx.publishesAccount` to send a transaction that names `account`. A
 * channel opened with the account in its `publishes` may name it.
 */
export function hideOwnAccount(
  exits: L1Exits,
  account: () => Promise<Address | undefined>,
): L1Exits {
  const check = async (to: Hex, data: Hex, publishes: readonly Address[] = []) => {
    const own = await account()
    if (!own || publishes.some((address) => address.toLowerCase() === own.toLowerCase())) return
    if (`${to}${data}`.toLowerCase().includes(own.slice(2).toLowerCase()))
      throw new WalletError("tx.publishesAccount", `call to ${to}`)
  }
  const checked = (channel: L1ExitChannel, publishes?: readonly Address[]): L1ExitChannel => ({
    ...channel,
    sendTransaction: async (to, data) => {
      await check(to, data, publishes)
      return channel.sendTransaction(to, data)
    },
  })
  return {
    viaHelperPage: () => exits.viaHelperPage(),
    walletChannel: async (opts) => checked(await exits.walletChannel(opts), opts.publishes),
    helperPageChannel: (params) => checked(exits.helperPageChannel(params), params.publishes),
    helperPageTransfer: async (transfer) => {
      await check(transfer.tx.to, transfer.tx.data)
      return exits.helperPageTransfer(transfer)
    },
  }
}
