import { AztecAddress, CompleteAddress, Fr } from "@aztec/aztec.js";
import { Token, TokenService } from "./TokenService";
import { getTestAccounts } from "src/utils";
import { Transaction } from "./TransactionService";
import { daiLogo, usdcLogo } from "src/assets";
import { ethLogo } from "src/assets";

export enum ENC_KEY_TYPE {
	MANUAL = 0,
	WEB3AUTH = 1,
}

export enum SIGN_KEY_TYPE {
	WEB_AUTHN = 0,
	ECDSA_K256 = 1,
	SCHNORR = 2,
	MULTISIG = 3,
}

type WebAuthnData = {
	userId: string;
	credentialId: string;
	pubkey: string;
};

// implement expirary: https://chatgpt.com/share/6728a439-57d4-8013-b7ea-5694318b16af
type EncKeyConfig = {
	type: ENC_KEY_TYPE;
	manualKey: string;
	web3authKey: string;
	web3authKeyCreatedAt?: number;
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
	private static readonly WEB3AUTH_EXPIRY = 86400; // 1 day

	// TODO: add web3authManager: Web3AuthManager
	constructor() {
		this.loadCurrentIndex();
		this.loadAccounts();

		if (this.currentIndex === null && this.totalAccounts > 0) {
			this.currentIndex = this.totalAccounts - 1;
			this.saveCurrentIndex();
		}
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

			const currentTime = Math.floor(Date.now() / 1000);

			// Iterate and remove expired web3authKey
			let updated = false;
			this.accounts.forEach((account, index) => {
				if (
					account.encKeyConfig.type === ENC_KEY_TYPE.WEB3AUTH &&
					account.encKeyConfig.web3authKeyCreatedAt &&
					currentTime - account.encKeyConfig.web3authKeyCreatedAt >
						AccountStorage.WEB3AUTH_EXPIRY
				) {
					account.encKeyConfig.web3authKey = "";
					delete account.encKeyConfig.web3authKeyCreatedAt;
					this.accounts.set(index, account);
					updated = true;
					console.log(
						`web3authKey for account ${index} has expired and was removed.`
					);
				}
			});

			if (updated) {
				this.saveAccounts();
			}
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

	getWeb3AuthKey(index: number): string | undefined {
		return this.accounts.get(index)?.encKeyConfig.web3authKey;
	}

	setWeb3AuthKey(index: number, key: string) {
		const account = this.accounts.get(index);
		if (account) {
			account.encKeyConfig.type = ENC_KEY_TYPE.WEB3AUTH;
			account.encKeyConfig.web3authKey = key;
			account.encKeyConfig.web3authKeyCreatedAt = Math.floor(Date.now() / 1000);
			this.accounts.set(index, account);
			this.saveAccounts();
		} else {
			console.error("Account not found");
		}
	}

	getSecretKey(): Fr | undefined {
		const currentAccount = this.getCurrentAccount();
		if (!currentAccount) {
			throw new Error("No account selected");
		}
		const encKeyConfig = currentAccount.encKeyConfig;
		console.log("encKeyConfig in getSecretKey: ", encKeyConfig);

		if (encKeyConfig.type === ENC_KEY_TYPE.MANUAL) {
			return Fr.fromString(encKeyConfig.manualKey);
		} else if (encKeyConfig.type == ENC_KEY_TYPE.WEB3AUTH) {
			return Fr.fromString(encKeyConfig.web3authKey);
		}

		throw new Error("No secret key found");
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

export class AccountTokenService {
	constructor(
		public accountStorage: AccountStorage,
		public tokenService: TokenService
	) {
		this.accountStorage = accountStorage;
		this.tokenService = tokenService;
	}

	addToken(tokenAddress: string) {
		const currentAccount = this.accountStorage.getCurrentAccount();
		if (!currentAccount) {
			throw new Error("No account selected");
		}
		currentAccount.tokens.push(tokenAddress);
		this.accountStorage.saveAccounts();
	}

	removeToken(tokenAddress: string) {
		const currentAccount = this.accountStorage.getCurrentAccount();
		if (!currentAccount) {
			throw new Error("No account selected");
		}
		currentAccount.tokens = currentAccount.tokens.filter(
			(token) => token !== tokenAddress
		);
		this.accountStorage.saveAccounts();
	}

	public getCurrentAccountTokens(): Token[] {
		const currentAccount = this.accountStorage.getCurrentAccount();
		if (!currentAccount) {
			throw new Error("No account selected");
		}

		const tokens = this.tokenService.getTokens();
		console.log("tokens in getCurrentAccountTokens: ", tokens);
		const currentAccoountTokens = tokens.filter((token) =>
			currentAccount.tokens.includes(token.address)
		);

		return currentAccoountTokens;
	}

	async getBalances(tokens?: string[]) {
		console.log("[accountTokenService.getBalances]...");
		const currentAccount = this.accountStorage.getCurrentAccount();
		if (!currentAccount) {
			throw new Error("No account selected");
		}

		console.log(
			"[accountTokenService.getBalances] currentAccount: ",
			currentAccount.address.toString()
		);

		const compAddress = CompleteAddress.fromString(currentAccount.address);
		console.log(
			"[accountTokenService.getBalances] address: ",
			compAddress.address.toString()
		);

		return await this.tokenService.getBalances(
			compAddress.address,
			tokens ? tokens : currentAccount.tokens
		);
	}

	async deployAndFaucet() {
		const currentAccount = this.accountStorage.getCurrentAccount();
		if (!currentAccount) {
			throw new Error("No account selected");
		}

		const id = currentAccount.tokens.length;
		if (id >= faucetAssets.length) {
			throw new Error("No more tokens to deploy");
		}

		const tokens = this.tokenService.getTokens();

		if (tokens.length === 0) {
			const testAcc = (await getTestAccounts())[0];
			for (const asset of faucetAssets) {
				const { address } = await this.tokenService.setupToken(testAcc, {
					name: asset.name,
					symbol: asset.symbol,
					decimals: asset.decimals,
					address: AztecAddress.ZERO.toString(),
				});

				await this.getFaucet(address.toString(), asset.amount);
				this.addToken(address.toString());
			}
		} else {
			for (let i = 0; i < tokens.length; i++) {
				await this.getFaucet(tokens[i].address, faucetAssets[i].amount);
			}
		}
	}

	async getFaucet(address: string, amount: string) {
		const testAcc = (await getTestAccounts())[0];
		await this.tokenService.mintTokenPublic(testAcc, address, amount);
		await this.tokenService.sendPublicToken(testAcc, address, amount);
		await this.tokenService.mintTokenPrivate(testAcc, address, amount);
		await this.tokenService.sendPrivateToken(testAcc, address, amount);
	}
}

const faucetAssets = [
	{
		name: "Ethereum",
		symbol: "ETH",
		decimals: 18,
		amount: "3",
	},
	{
		name: "Dai Stablecoin",
		symbol: "DAI",
		decimals: 18,
		amount: "1000",
	},
	{
		name: "USD Coin",
		symbol: "USDC",
		decimals: 6,
		amount: "1000",
	},
];

export const ASSET_CONSTANTS = {
	ETH: {
		price: 2851.77,
		change: 1.34,
		changeAmount: 164.64,
		logo: ethLogo,
	},
	DAI: {
		price: 1.0,
		change: 0.02,
		changeAmount: 0.12,
		logo: daiLogo,
	},
	USDC: {
		price: 1.0,
		change: 0.02,
		changeAmount: 0.12,
		logo: usdcLogo,
	},
};
