import { Transaction } from "src/types"
import { AccountStorage, NetworkStorage } from "./storages"
import { TransactionStatus } from "src/types"
import { TokenInTxService } from "src/types"
import { TokenAction } from "src/types"
import { assert } from "ts-essentials"

export class TransactionService {
  public static async getTransactions() {
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")
    return currentAccount.transactions
  }

  private static _addTransaction(transaction: Transaction) {
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")

    currentAccount.transactions.push(transaction)
    AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
  }

  public static addNonTokenTransaction(transaction: Transaction) {
    assert(!transaction.token && transaction.action !== "", "Use addTokenTransaction")
    this._addTransaction({
      action: "",
      token: null,
      timestamp: Date.now(),
      status: transaction.status,
      txHash: transaction.txHash,
    })
  }

  public static addTokenTransaction(
    action: TokenAction,
    token: TokenInTxService | null,
    status: TransactionStatus,
    txHash: string,
    recipient?: string,
  ) {
    assert(token, "Token must be provided")
    assert(action !== "", "Action must be token related")

    this._addTransaction({
      action,
      token,
      timestamp: Date.now(),
      status,
      txHash: "0x" + txHash,
      to: recipient,
    })
  }

  public static clearTransactions() {
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")
    currentAccount.transactions = []
    AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
  }
}
