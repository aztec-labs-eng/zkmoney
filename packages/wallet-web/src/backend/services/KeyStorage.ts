// Utility functions and imports
import { pbkdf2 } from "ethereum-cryptography/pbkdf2";
import { hexToBytes, toHex, utf8ToBytes } from "ethereum-cryptography/utils";
import { Fr } from "node_modules/@aztec/foundation/dest/fields/fields";
import {
	AccountStorage,
	deriveMasterSecretKeyFromMnemonic,
	ENC_KEY_TYPE,
} from "..";

export type EncryptedSeedData = {
	salt: string;
	iv: string;
	ciphertext: string;
};

export class KeyStorage {
	private static readonly ITERATIONS = 131072;
	private static readonly KEY_LENGTH = 32; // 256 bits for AES-256
	private static readonly SALT_LENGTH = 16; // 128-bit salt
	private static readonly HASH_ALGORITHM = "sha256";

	constructor(private accountStorage: AccountStorage) {}

	//// Internal functions ////

	// Function to generate a cryptographically secure random salt
	private generateSalt(length: number = KeyStorage.SALT_LENGTH): Uint8Array {
		return window.crypto.getRandomValues(new Uint8Array(length));
	}

	// Function to derive a key from password and salt using PBKDF2
	private async deriveKeyFromPassword(
		password: string,
		salt: Uint8Array
	): Promise<Uint8Array> {
		const passwordBytes = utf8ToBytes(password);
		const derivedKey = await pbkdf2(
			passwordBytes,
			salt,
			KeyStorage.ITERATIONS,
			KeyStorage.KEY_LENGTH,
			KeyStorage.HASH_ALGORITHM
		);
		return derivedKey;
	}

	// Function to encrypt data using AES-GCM
	private async encryptData(
		plaintext: string,
		key: Uint8Array
	): Promise<{ ciphertext: string; iv: string }> {
		const encoder = new TextEncoder();
		const data = encoder.encode(plaintext);

		// Generate a random IV
		const iv = window.crypto.getRandomValues(new Uint8Array(12)); // 96-bit nonce for GCM

		// Import the key for AES-GCM
		const cryptoKey = await window.crypto.subtle.importKey(
			"raw",
			key,
			{ name: "AES-GCM" },
			false,
			["encrypt"]
		);

		// Encrypt the data
		const encrypted = await window.crypto.subtle.encrypt(
			{
				name: "AES-GCM",
				iv: iv,
			},
			cryptoKey,
			data
		);

		return {
			ciphertext: toHex(new Uint8Array(encrypted)),
			iv: toHex(iv),
		};
	}

	// Function to decrypt data using AES-GCM
	private async decryptData(
		ciphertext: string,
		iv: string,
		key: Uint8Array
	): Promise<string> {
		console.log("decryptData...");
		console.log("ciphertext: ", ciphertext);
		console.log("iv: ", iv);
		console.log("key: ", key);

		const encryptedBytes = hexToBytes(ciphertext);
		const ivBytes = hexToBytes(iv);

		// Import the key for AES-GCM
		const cryptoKey = await window.crypto.subtle.importKey(
			"raw",
			key,
			{ name: "AES-GCM" },
			false,
			["decrypt"]
		);

		console.log("cryptoKey: ", cryptoKey);

		// Decrypt the data
		const decrypted = await window.crypto.subtle.decrypt(
			{
				name: "AES-GCM",
				iv: ivBytes,
			},
			cryptoKey,
			encryptedBytes
		);

		console.log("decrypted: ", decrypted);

		const decoder = new TextDecoder();
		return decoder.decode(decrypted);
	}

	//// External functions ////

	public removeKeyData(): void {
		const encKeyConfig = this.accountStorage.getEncKeyConfig();
		if (encKeyConfig) {
			this.accountStorage.setEncKeyConfig({
				...encKeyConfig,
				encryptedSeedData: undefined,
			});
		}
	}

	public async encryptMnemonicAndStore(
		password: string,
		mnemonic: string
	): Promise<void> {
		console.log("encryptMnemonicAndStore...");
		if (await this.isEncryptedDataStored()) return;

		const salt = this.generateSalt();
		const key = await this.deriveKeyFromPassword(password, salt);

		const { ciphertext, iv } = await this.encryptData(mnemonic, key);

		const storageObject: EncryptedSeedData = {
			salt: toHex(salt),
			iv,
			ciphertext,
		};

		console.log("storageObject in encryptMnemonicAndStore: ", storageObject);

		const encKeyConfig = this.accountStorage.getEncKeyConfig();
		console.log("encKeyConfig in encryptMnemonicAndStore:", encKeyConfig);
		if (encKeyConfig && encKeyConfig.type === ENC_KEY_TYPE.MANUAL) {
			console.log("calling setEncKeyConfig...");
			this.accountStorage.setEncKeyConfig({
				...encKeyConfig,
				encryptedSeedData: storageObject,
			});
		}
	}

	public async isEncryptedDataStored(): Promise<boolean> {
		const encKeyConfig = this.accountStorage.getEncKeyConfig();
		return encKeyConfig?.encryptedSeedData !== undefined;
	}

	// Method to retrieve and decrypt key data from local storage
	public async getMnemonic(password: string): Promise<string | undefined> {
		try {
			const encKeyConfig = this.accountStorage.getEncKeyConfig();
			console.log("encKeyConfig in getMnemonic: ", encKeyConfig);
			if (!encKeyConfig?.encryptedSeedData) {
				throw new Error("No encrypted seed data found.");
			}

			const { salt, iv, ciphertext } = encKeyConfig.encryptedSeedData;
			console.log("salt in getMnemonic: ", salt);
			console.log("iv in getMnemonic: ", iv);
			console.log("ciphertext in getMnemonic: ", ciphertext);

			const retrievedSalt = hexToBytes(salt);
			const retrievedIV = iv;
			const retrievedCiphertext = ciphertext;

			// Re-derive the key using the same password and salt
			const derivedKey = await this.deriveKeyFromPassword(
				password,
				new Uint8Array(retrievedSalt)
			);

			console.log("derivedKey: ", derivedKey);

			// Decrypt the ciphertext => mnemonic
			const decryptedText = await this.decryptData(
				retrievedCiphertext,
				retrievedIV,
				derivedKey
			);
			console.log("decryptedText: ", decryptedText);

			return decryptedText;
		} catch (error) {
			console.error("Decryption failed:", error);
			return undefined;
		}
	}

	public async getCurrentSecretKey(password: string): Promise<Fr | undefined> {
		const currentAccount = this.accountStorage.getCurrentAccount();
		if (!currentAccount) {
			throw new Error("No account selected");
		}

		const encKeyConfig = this.accountStorage.getEncKeyConfig();
		console.log("encKeyConfig in getCurrentSecretKey: ", encKeyConfig);
		if (!encKeyConfig || encKeyConfig.type !== ENC_KEY_TYPE.MANUAL) {
			throw new Error("No manual key is found");
		}

		if (password === "") {
			throw new Error("No password provided");
		}

		const mnemonic = await this.getMnemonic(password);
		console.log("mnemonic in getCurrentSecretKey: ", mnemonic);
		if (!mnemonic) throw new Error("No mnemonic found");

		const currIndex = this.accountStorage.getCurrentIndex();
		console.log("currIndex in getCurrentSecretKey: ", currIndex);
		if (currIndex == null) throw new Error("No account selected");

		const secretKey = deriveMasterSecretKeyFromMnemonic(mnemonic, currIndex);
		console.log("secretKey in getCurrentSecretKey: ", secretKey);
		return secretKey;
	}

	public async getSecretKeyWithIndex(
		password: string,
		index: number
	): Promise<Fr | undefined> {
		if (!password) {
			throw new Error("No password provided");
		}

		const mnemonic = await this.getMnemonic(password);
		if (!mnemonic) throw new Error("No mnemonic found");

		const secretKey = deriveMasterSecretKeyFromMnemonic(mnemonic, index);

		return secretKey;
	}
}
