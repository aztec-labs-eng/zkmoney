import { Transaction } from "src/types"
import { AccountStorage } from "./AccountStorage"
import { TransactionStatus } from "src/types"
import { TokenInTxService } from "src/types"
import { TokenAction } from "src/types"
import { assert } from "ts-essentials"

export class TransactionService {
  constructor(public accountStorage: AccountStorage) {
    this.accountStorage = accountStorage
  }

  async getTransactions() {
    const currentAccount = this.accountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")
    return currentAccount.transactions
  }

  private _addTransaction(transaction: Transaction) {
    const currentAccount = this.accountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")

    currentAccount.transactions.push(transaction)
    this.accountStorage.saveAccounts()
  }

  public addNonTokenTransaction(transaction: Transaction) {
    assert(!transaction.token && transaction.action !== "", "Use addTokenTransaction")
    this._addTransaction({
      action: "",
      token: null,
      timestamp: Date.now(),
      status: transaction.status,
      txHash: transaction.txHash,
    })
  }

  public addTokenTransaction(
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

  async clearTransactions() {
    const currentAccount = this.accountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")
    currentAccount.transactions = []
    this.accountStorage.saveAccounts()
  }
}
