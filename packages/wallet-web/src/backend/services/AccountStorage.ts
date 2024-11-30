import { EncryptedSeedData } from "./KeyStorage";
import { Transaction } from "./TransactionService";

export enum ENC_KEY_TYPE {
	MANUAL = 1,
	WEB3AUTH = 2,
}

export enum SIGN_KEY_TYPE {
	WEB_AUTHN = 1,
	ECDSA_K256 = 2,
	SCHNORR = 3,
	MULTISIG = 4,
	// add web3auth...?
}

type WebAuthnData = {
	userId: string;
	credentialId: string;
	pubkey: string;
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
	signKeyConfig: SignKeyConfig;
	tokens: string[];
	transactions: Transaction[];
};

export type EncKeyConfig = {
	type: ENC_KEY_TYPE;
	encryptedSeedData?: EncryptedSeedData;
};

const STORAGE_KEY_PREFIX = "obsidion_wallet_";

const storageKey = {
	accounts: `${STORAGE_KEY_PREFIX}accounts`,
	currentIndex: `${STORAGE_KEY_PREFIX}current_index`,
	encKeyConfig: `${STORAGE_KEY_PREFIX}enc_key_config`,
	isImportedWallet: `${STORAGE_KEY_PREFIX}is_imported_wallet`,
};

export class AccountStorage {
	private encKeyConfig: EncKeyConfig | undefined = undefined;
	private accounts: Map<number, AccountState> = new Map();
	private totalAccounts: number = 0;
	private currentIndex: number | undefined = undefined;
	private isImportedWallet: boolean = false;

	constructor() {
		this.loadEncKeyConfig();
		this.loadCurrentIndex();
		this.loadAccounts();
		this.loadIsImportedWallet();

		if (this.currentIndex === undefined && this.totalAccounts > 0) {
			this.currentIndex = this.totalAccounts - 1;
			this.saveCurrentIndex();
		}
	}

	private loadEncKeyConfig() {
		const storedEncKeyConfig = localStorage.getItem(storageKey.encKeyConfig);
		this.encKeyConfig = storedEncKeyConfig
			? JSON.parse(storedEncKeyConfig)
			: undefined;
	}

	private loadCurrentIndex() {
		const storedIndex = localStorage.getItem(storageKey.currentIndex);
		this.currentIndex = storedIndex ? parseInt(storedIndex, 10) : undefined;
	}

	private loadAccounts() {
		const accounts = localStorage.getItem(storageKey.accounts);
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

	private loadIsImportedWallet() {
		const storedIsImportedWallet = localStorage.getItem(
			storageKey.isImportedWallet
		);
		this.isImportedWallet = storedIsImportedWallet === "true";
	}

	private saveEncKeyConfig() {
		if (this.encKeyConfig) {
			localStorage.setItem(
				storageKey.encKeyConfig,
				JSON.stringify(this.encKeyConfig)
			);
		}
	}

	private saveCurrentIndex() {
		if (this.currentIndex !== undefined) {
			localStorage.setItem(
				storageKey.currentIndex,
				this.currentIndex.toString()
			);
		} else {
			localStorage.removeItem(storageKey.currentIndex);
		}
	}

	public saveAccounts() {
		const accountsArray = Array.from(this.accounts.entries());
		localStorage.setItem(storageKey.accounts, JSON.stringify(accountsArray));
	}

	private saveIsImportedWallet() {
		localStorage.setItem(
			storageKey.isImportedWallet,
			this.isImportedWallet.toString()
		);
	}

	setEncKeyConfig(encKeyConfig: EncKeyConfig) {
		console.log("setEncKeyConfig...");
		console.log("encKeyConfig: ", encKeyConfig);
		if (encKeyConfig.type === undefined) {
			this.encKeyConfig = undefined;
		} else {
			this.encKeyConfig = encKeyConfig;
		}
		this.saveEncKeyConfig();
	}

	setCurrentIndex(index: number | undefined) {
		if (index === undefined) {
			this.currentIndex = undefined;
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

	addAccount(accountState: AccountState) {
		const newIndex = this.totalAccounts === 0 ? 0 : this.totalAccounts;
		this.accounts.set(newIndex, accountState);
		this.totalAccounts++;
		if (newIndex === 0 && this.currentIndex === undefined) {
			this.setCurrentIndex(newIndex);
		}
		this.saveAccounts();
	}

	setIsImportedWallet(isImportedWallet: boolean) {
		this.isImportedWallet = isImportedWallet;
		this.saveIsImportedWallet();
	}

	removeAccount(index: number) {
		if (!this.accounts.has(index)) {
			console.error("Account index does not exist");
			return;
		}
		this.accounts.delete(index);
		this.totalAccounts--;

		if (this.currentIndex === index) {
			this.currentIndex = this.totalAccounts > 0 ? 0 : undefined;
			this.saveCurrentIndex();
		} else if (this.currentIndex !== undefined && this.currentIndex > index) {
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
	getEncKeyConfig(): EncKeyConfig | undefined {
		return this.encKeyConfig;
	}

	getCurrentIndex(): number | undefined {
		if (this.currentIndex === undefined) {
			// directly fetch from local storage in case currentIndex is not set yet.
			const storedIndex = localStorage.getItem(storageKey.currentIndex);
			return storedIndex ? parseInt(storedIndex, 10) : undefined;
		}

		return this.currentIndex;
	}

	getAccounts(): AccountState[] {
		return Array.from(this.accounts.values());
	}

	getAccount(index: number): AccountState | undefined {
		return this.accounts.get(index);
	}

	getIsImportedWallet(): boolean {
		return this.isImportedWallet;
	}

	getCurrentAccount(): AccountState | undefined {
		if (this.currentIndex === undefined) {
			return undefined;
		}
		return this.accounts.get(this.currentIndex);
	}

	getTotalAccountLen(): number {
		return this.totalAccounts;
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
}
