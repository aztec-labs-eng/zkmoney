import { AccountStorage } from "./AccountStorage";

export type TokenAction =
  | "send"
  | "shield"
  | "unshield"
  | "redeem"
  | "mint"
  | "burn"
  | "";

export type TransactionStatus = "pending" | "success" | "failed";

export type Transaction = {
  action: TokenAction;
  token: TokenInTxService | null;
  from?: string;
  to?: string;
  timestamp: number;
  status: TransactionStatus;
  txHash: string;
};

export type TokenInTxService = {
  address: string;
  name: string;
  symbol: string;
  decimals: number;
  logo: string;
  amount: number;
  price: number;
};

export class TransactionService {
  constructor(public accountStorage: AccountStorage) {
    this.accountStorage = accountStorage;
  }

  async getTransactions() {
    const currentAccount = this.accountStorage.getCurrentAccount();
    if (!currentAccount) {
      throw new Error("No account selected");
    }
    return currentAccount.transactions;
  }

  private _addTransaction(transaction: Transaction) {
    const currentAccount = this.accountStorage.getCurrentAccount();
    if (!currentAccount) {
      throw new Error("No account selected");
    }

    currentAccount.transactions.push(transaction);
    this.accountStorage.saveAccounts();
  }

  public addNonTokenTransaction(transaction: Transaction) {
    if (transaction.token || transaction.action !== "") {
      throw new Error("Use addTokenTransaction");
    }
    this._addTransaction({
      action: "",
      token: null,
      timestamp: Date.now(),
      status: transaction.status,
      txHash: transaction.txHash,
    });
  }

  public addTokenTransaction(
    action: TokenAction,
    token: TokenInTxService | null,
    status: TransactionStatus,
    txHash: string,
    recipient?: string
  ) {
    if (!token) {
      throw new Error("Token must be provided");
    }

    if (action === "") {
      throw new Error("Action must be token related");
    }

    this._addTransaction({
      action,
      token,
      timestamp: Date.now(),
      status,
      txHash: "0x" + txHash,
      to: recipient,
    });
  }

  async clearTransactions() {
    const currentAccount = this.accountStorage.getCurrentAccount();
    if (!currentAccount) {
      throw new Error("No account selected");
    }
    currentAccount.transactions = [];
    this.accountStorage.saveAccounts();
  }
}
