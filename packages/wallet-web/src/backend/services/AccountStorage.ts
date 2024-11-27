// import { Fr } from "@aztec/aztec.js";
import { Transaction } from "./TransactionService";
// import { deriveMasterSecretKeyFromMnemonic, deriveMnemonic } from "../utils";
// import { KeyStorage } from "./KeyStorage";

export enum ENC_KEY_TYPE {
  MANUAL = 0,
  WEB3AUTH = 1,
}

export enum SIGN_KEY_TYPE {
  WEB_AUTHN = 0,
  ECDSA_K256 = 1,
  SCHNORR = 2,
  MULTISIG = 3,
  // add web3auth...?
}

type WebAuthnData = {
  userId: string;
  credentialId: string;
  pubkey: string;
};

// implement expirary: https://chatgpt.com/share/6728a439-57d4-8013-b7ea-5694318b16af
type EncKeyConfig = {
  type: ENC_KEY_TYPE;
};

type SignKeyConfig = {
  type: SIGN_KEY_TYPE;
  webauthnData: WebAuthnData;
  ecdsaKey: string;
  schnorrKey: string;
};

export type AccountState = {
  name: string;
  address: string;
  encKeyConfig: EncKeyConfig;
  signKeyConfig: SignKeyConfig;
  tokens: string[];
  transactions: Transaction[];
};

export class AccountStorage {
  private accounts: Map<number, AccountState> = new Map();
  private totalAccounts: number = 0;
  private currentIndex: number | null = null;
  // private keyStorage: KeyStorage; // for manual key
  // private static readonly WEB3AUTH_EXPIRY = 86400; // 1 day

  // TODO: add web3authManager: Web3AuthManager
  constructor() {
    this.loadCurrentIndex();
    this.loadAccounts();

    if (this.currentIndex === null && this.totalAccounts > 0) {
      this.currentIndex = this.totalAccounts - 1;
      this.saveCurrentIndex();
    }

    // this.keyStorage = new KeyStorage();
  }

  private loadCurrentIndex() {
    const storedIndex = localStorage.getItem("currentIndex");
    this.currentIndex = storedIndex ? parseInt(storedIndex, 10) : null;
  }

  private saveCurrentIndex() {
    if (this.currentIndex !== null) {
      localStorage.setItem("currentIndex", this.currentIndex.toString());
    } else {
      localStorage.removeItem("currentIndex");
    }
  }

  private loadAccounts() {
    const accounts = localStorage.getItem("accounts");
    if (accounts) {
      const accountsArray: [number, AccountState][] = JSON.parse(accounts);
      this.accounts = new Map<number, AccountState>(accountsArray);
      this.totalAccounts = this.accounts.size;
      this.saveAccounts();
    } else {
      this.accounts = new Map();
      this.totalAccounts = 0;
    }
  }

  public saveAccounts() {
    const accountsArray = Array.from(this.accounts.entries());
    localStorage.setItem("accounts", JSON.stringify(accountsArray));
  }

  async setCurrentIndex(index: number | null) {
    if (index === null) {
      this.currentIndex = null;
      this.saveCurrentIndex();
    } else {
      if (index >= 0 && index < this.totalAccounts) {
        this.currentIndex = index;
        this.saveCurrentIndex();
      } else {
        console.error("Invalid account index");
      }
    }
  }

  async addAccount(accountState: AccountState) {
    const newIndex = this.totalAccounts === 0 ? 0 : this.totalAccounts;
    this.accounts.set(newIndex, accountState);
    this.totalAccounts++;
    if (newIndex === 0 && this.currentIndex === null) {
      this.setCurrentIndex(newIndex);
    }
    this.saveAccounts();
  }

  async removeAccount(index: number) {
    if (!this.accounts.has(index)) {
      console.error("Account index does not exist");
      return;
    }
    this.accounts.delete(index);
    this.totalAccounts--;

    if (this.currentIndex === index) {
      this.currentIndex = this.totalAccounts > 0 ? 0 : null;
      this.saveCurrentIndex();
    } else if (this.currentIndex !== null && this.currentIndex > index) {
      this.currentIndex--;
      this.saveCurrentIndex();
    }
    this.saveAccounts();
  }

  setAccountName(index: number, name: string) {
    const account = this.accounts.get(index);
    if (account) {
      account.name = name;
      this.accounts.set(index, account);
      this.saveAccounts();
    }
  }

  // getters

  getcurrentIndex(): number | null {
    return this.currentIndex;
  }

  getAccounts(): AccountState[] {
    return Array.from(this.accounts.values());
  }

  getAccount(index: number): AccountState | undefined {
    return this.accounts.get(index);
  }

  getCurrentAccount(): AccountState | undefined {
    if (this.currentIndex === null) {
      return undefined;
    }
    return this.accounts.get(this.currentIndex);
  }

  getTotalAccountLen(): number {
    return this.totalAccounts;
  }

  getEncKeyTypeForCurrentAccount(): ENC_KEY_TYPE {
    const currentAccount = this.getCurrentAccount();
    if (!currentAccount) {
      throw new Error("No account selected");
    }
    return currentAccount.encKeyConfig.type;
  }

  getSignKeyTypeForCurrentAccount(): SIGN_KEY_TYPE {
    const currentAccount = this.getCurrentAccount();
    if (!currentAccount) {
      throw new Error("No account selected");
    }
    return currentAccount.signKeyConfig.type;
  }

  getTokens(): string[] {
    const currentAccount = this.getCurrentAccount();
    if (!currentAccount) {
      throw new Error("No account selected");
    }
    return currentAccount.tokens;
  }

  getAccountName(): string {
    const currentAccount = this.getCurrentAccount();
    if (!currentAccount) {
      throw new Error("No account selected");
    }
    return currentAccount.name;
  }

  // async getCurrentSecretKey(password: string): Promise<Fr | undefined> {
  // 	const currentAccount = this.getCurrentAccount();
  // 	if (!currentAccount) {
  // 		throw new Error("No account selected");
  // 	}
  // 	const encKeyConfig = currentAccount.encKeyConfig;
  // 	console.log("encKeyConfig in getSecretKey: ", encKeyConfig);

  // 	if (encKeyConfig.type !== ENC_KEY_TYPE.MANUAL)
  // 		throw new Error("No manual key is found");

  // 	if (password === "") {
  // 		throw new Error("No password provided");
  // 	}

  // 	const mnemonic = await this.keyStorage.getMnemonic(password);
  // 	console.log("mnemonic in getCurrentSecretKey: ", mnemonic);
  // 	if (!mnemonic) throw new Error("No mnemonic found");

  // 	const currIndex = this.getcurrentIndex();
  // 	console.log("currIndex in getCurrentSecretKey: ", currIndex);
  // 	if (currIndex == null) throw new Error("No account selected");

  // 	const secretKey = deriveMasterSecretKeyFromMnemonic(mnemonic, currIndex);
  // 	console.log("secretKey in getCurrentSecretKey: ", secretKey);
  // 	return secretKey;
  // }

  // async getSecretKeyWithIndex(
  // 	password: string,
  // 	index: number
  // ): Promise<Fr | undefined> {
  // 	if (!password) {
  // 		throw new Error("No password provided");
  // 	}

  // 	const mnemonic = await this.keyStorage.getMnemonic(password);
  // 	if (!mnemonic) throw new Error("No mnemonic found");

  // 	const secretKey = deriveMasterSecretKeyFromMnemonic(mnemonic, index);

  // 	return secretKey;
  // }

  // async storeEncryptedMnemonic(password: string, mnemonic: string) {
  // 	await this.keyStorage.encryptMnemonicAndStore(password, mnemonic);
  // }

  // async doesEncryptedMnemonicExist(): Promise<boolean> {
  // 	return await this.keyStorage.isEncryptedDataStored();
  // }

  // async getMnemonic(password: string): Promise<string | undefined> {
  // 	return await this.keyStorage.getMnemonic(password);
  // }
}
