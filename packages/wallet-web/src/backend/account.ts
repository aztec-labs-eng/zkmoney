import { Fr, AccountWallet } from "@aztec/aztec.js";
import { AztecAddress } from "@aztec/circuits.js";
import { WebauthnAuthenticator } from "../sdk/kernel/authenticators/WebAuthnAuthenticator.js";
import { getKernelWallet } from "../sdk/kernel/index.js";
import { pxe } from "../utils/constants.js";

export enum ENC_KEY_TYPE {
	manual = 0,
	web3auth = 1,
}

export enum SIGN_KEY_TYPE {
	webAuthn = 0,
	ecdsak256 = 1,
	schnorr = 2,
}

type WebAuthnData = {
	userId: string;
	credentialId: string;
	pubkey: string;
};

type EncKeyConfig = {
	type: ENC_KEY_TYPE;
	manualKey: string;
	web3authKey: string;
};

type SignKeyConfig = {
	type: SIGN_KEY_TYPE;
	webauthnData: WebAuthnData;
	ecdsaKey: string;
	schnorrKey: string;
};

type AccountState = {
	address: string;
	encKeyConfig: EncKeyConfig;
	signKeyConfig: SignKeyConfig;
};

export class AccountStorage {
	private accounts: Map<number, AccountState> = new Map();
	private totalAccounts: number = 0;
	private currentIndex: number | null = null;

	// will be obsolete once we have web3authManager.
	private mockSecretKey: Fr = Fr.ZERO;

	// TODO: add web3authManager: Web3AuthManager
	constructor() {
		this.loadCurrentIndex();
		this.loadAccounts();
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
		} else {
			this.accounts = new Map();
			this.totalAccounts = 0;
		}
	}

	private saveAccounts() {
		const accountsArray = Array.from(this.accounts.entries());
		localStorage.setItem("accounts", JSON.stringify(accountsArray));
	}

	async getCurrentWallet(): Promise<AccountWallet | null> {
		if (this.currentIndex === null) {
			return null;
		}

		const account = this.accounts.get(this.currentIndex);
		if (!account) {
			return null;
		}

		if (account.signKeyConfig.type !== SIGN_KEY_TYPE.webAuthn) {
			console.error("Unsupported sign key type");
			return null;
		}

		const webAuthnAuthenticator = new WebauthnAuthenticator(
			AztecAddress.ZERO,
			account.signKeyConfig.webauthnData.userId,
			account.signKeyConfig.webauthnData.credentialId,
			Buffer.from(account.signKeyConfig.webauthnData.pubkey, "hex")
		);

		return await getKernelWallet(
			pxe,
			this.mockSecretKey,
			webAuthnAuthenticator
		);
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
		const newIndex = this.totalAccounts;
		this.accounts.set(newIndex, accountState);
		this.totalAccounts++;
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

	getcurrentIndex(): number | null {
		return this.currentIndex;
	}

	getAccounts(): AccountState[] {
		return Array.from(this.accounts.values());
	}

	getTotalAccount(): number {
		return this.totalAccounts;
	}
}
