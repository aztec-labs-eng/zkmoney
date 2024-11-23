import { Fr } from "@aztec/circuits.js";
import { mnemonicToSeedSync, entropyToMnemonic } from "bip39";
import { BIP32Factory } from "bip32";
import * as tinySecp256k1 from "tiny-secp256k1";
import { pbkdf2 } from "ethereum-cryptography/pbkdf2";
import { hexToBytes, toHex, utf8ToBytes } from "ethereum-cryptography/utils";
// TODO: figure out what coin type to use.
const COIN_TYPE = "60";

export function deriveMasterSecretKey(entropy: string, index: number): Fr {
	const mnemonic = deriveMnemonic(entropy);
	const privateKey = derivePrivateKey(mnemonic, index);
	// Convert Buffer to BigInt
	const privateKeyBigInt = BigInt("0x" + privateKey.toString("hex"));

	if (privateKeyBigInt > Fr.MODULUS) {
		const secretKey = new Fr(privateKeyBigInt % Fr.MODULUS);
		return secretKey;
	} else {
		return new Fr(privateKeyBigInt);
	}
}

function deriveMnemonic(entropy: string): string {
	// Ensure the entropy is in the correct format and length
	const entropyBuffer = Buffer.from(
		entropy.startsWith("0x") ? entropy.slice(2) : entropy,
		"hex"
	);
	return entropyToMnemonic(entropyBuffer);
}

function derivePrivateKey(mnemonic: string, index: number): Buffer {
	const seed = mnemonicToSeedSync(mnemonic);
	const node = BIP32Factory(tinySecp256k1).fromSeed(seed);
	const childNode = node.derivePath(`m/44'/${COIN_TYPE}'/0'/0/${index}`);
	if (!childNode.privateKey) {
		throw new Error(
			"Unable to derive private key from the given mnemonic and index."
		);
	}

	return Buffer.from(childNode.privateKey);
}

// pbkdf2
const ITERATIONS = 131072;
const KEY_LENGTH = 32; // 256 bits for AES-256
const SALT_LENGTH = 16; // 128-bit salt
const HASH_ALGORITHM = "sha256";

// Function to generate a cryptographically secure random salt
function generateSalt(length: number = SALT_LENGTH): Uint8Array {
	return window.crypto.getRandomValues(new Uint8Array(length));
}

// Function to derive a key from password and salt using PBKDF2
async function deriveKeyFromPassword(
	password: string,
	salt: Uint8Array
): Promise<Uint8Array> {
	const passwordBytes = utf8ToBytes(password);
	const derivedKey = await pbkdf2(
		passwordBytes,
		salt,
		ITERATIONS,
		KEY_LENGTH,
		HASH_ALGORITHM
	);
	return derivedKey;
}

// Function to encrypt data using AES-GCM
async function encryptData(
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
async function decryptData(
	ciphertext: string,
	iv: string,
	key: Uint8Array
): Promise<string> {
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

	// Decrypt the data
	const decrypted = await window.crypto.subtle.decrypt(
		{
			name: "AES-GCM",
			iv: ivBytes,
		},
		cryptoKey,
		encryptedBytes
	);

	const decoder = new TextDecoder();
	return decoder.decode(decrypted);
}

const ENCRYPTION_KEY_STORAGE_KEY = "encKey";

type EncryptedData = {
	salt: Uint8Array;
	ciphertext: string;
	iv: string;
};

export async function createManualEncKey(
	password: string
): Promise<{ mnemonic: string; encryptedData: EncryptedData }> {
	const salt = generateSalt();
	const key = await deriveKeyFromPassword(password, salt);

	const rand = Fr.random();
	const mnemonic = deriveMnemonic(rand.toString());
	const { ciphertext, iv } = await encryptData(mnemonic, key);
	return { mnemonic, encryptedData: { salt, ciphertext, iv } };
}

export async function storeManualEncKey(
	salt: Uint8Array,
	ciphertext: string,
	iv: string
) {
	const storageObject = {
		salt: toHex(salt),
		iv,
		ciphertext,
	};
	localStorage.setItem(
		ENCRYPTION_KEY_STORAGE_KEY,
		JSON.stringify(storageObject)
	);
}

export async function getManualEncKey(
	password: string
): Promise<string | undefined> {
	try {
		const storedData = JSON.parse(
			localStorage.getItem(ENCRYPTION_KEY_STORAGE_KEY) || "{}"
		);
		if (!storedData.salt || !storedData.iv || !storedData.ciphertext) {
			throw new Error("Incomplete encrypted data.");
		}

		const retrievedSalt = hexToBytes(storedData.salt);
		const retrievedIV = storedData.iv;
		const retrievedCiphertext = storedData.ciphertext;

		// Re-derive the key using the same password and salt
		const derivedKey = await deriveKeyFromPassword(
			password,
			new Uint8Array(retrievedSalt)
		);

		// Decrypt the ciphertext
		const decryptedText = await decryptData(
			retrievedCiphertext,
			retrievedIV,
			derivedKey
		);

		return decryptedText;
	} catch (error) {
		console.error("Decryption failed:", error);
	}
}
